import path from 'node:path';
import { GraphBuilder, humanize, slug } from '../graph/builder.js';
import type { KnowledgeGraph, GraphNode, ServiceKind } from '../graph/types.js';
import { CODE_EXT, exists, readText, walk, type FileEntry } from './fs.js';
import { discoverServices, techFromImage, type InfraCandidate } from './discovery.js';
import { loadConfig, globToRegex, type VoyageConfig } from './config.js';
import { analyzeTsFile, type TsFileFacts } from './ts-analyzer.js';
import { analyzeGenericFile, langOfExt } from './generic-analyzer.js';
import type { ClassFact, FileFacts } from './facts.js';
import { parseOpenApi, parseSqlSchema, parsePrismaSchema, parseEnvFile, parseConfigObject, type TableDef, type ConfigEntry } from './spec-parsers.js';
import { classifyDocType, classifyDomain, classifyServiceKind } from './classify.js';
import type { AnalysisContext, ServiceCtx, InfraCtx } from './context.js';
import { resolveConnections } from './connections.js';
import { refineWithAI } from './ai.js';
import { parseGatewayRoutes, gatewayPathFor } from './spring-gateway.js';

export interface AnalyzeOptions {
  name?: string;
  progress?: (msg: string) => void;
  ai?: boolean;
  maxFiles?: number;
}

const SRC_ROOTS = ['src', 'app', 'lib', 'internal', 'cmd', 'pkg', 'server', 'source', 'api', 'core'];
const OBJECT_DIR_RE = /(^|\/)(models?|entities|entity|domain|types|dto|dtos|schemas?|contracts|interfaces|events|messages|proto)(\/|$)/i;
const OBJECT_NAME_RE = /(Dto|DTO|Request|Response|Entity|Model|Event|Command|Payload|Record|Message|Schema|Input|Output|Params|Result)$/;

export async function analyzeRepository(root: string, opts: AnalyzeOptions = {}): Promise<KnowledgeGraph> {
  root = path.resolve(root);
  const progress = opts.progress ?? (() => {});
  const config = loadConfig(root);
  const systemName = opts.name ?? config.name ?? humanize(path.basename(root));
  const g = new GraphBuilder(systemName, root);

  progress('Analyzing repository...');
  const files = walk(root, { maxFiles: opts.maxFiles });
  progress(`Discovering services... (${files.length} files)`);
  const discovery = discoverServices(root, config.ignore ?? []);
  for (const n of discovery.notes) g.warnings.push(n);

  const ctx: AnalysisContext = { root, config, services: [], infra: [], schemaTables: [], progress };

  // ------------------------------------------------------------ infra nodes from compose
  for (const inf of discovery.infra) {
    const node = addInfraNode(g, inf);
    ctx.infra.push({ cand: inf, node, aliases: aliasesFor([inf.name, inf.id]) });
  }

  // ------------------------------------------------------------ assign files to services
  const svcByDir = [...discovery.services].sort((a, b) => b.dir.length - a.dir.length);
  const fileOwner = new Map<string, string>(); // rel -> service dir
  const unowned: FileEntry[] = [];
  for (const f of files) {
    const owner = svcByDir.find((s) => s.dir === '' || f.rel === s.dir || f.rel.startsWith(s.dir + '/'));
    if (owner) fileOwner.set(f.rel, owner.dir);
    else unowned.push(f);
  }

  // ------------------------------------------------------------ per-service analysis
  let fileCount = 0;
  for (const cand of discovery.services) {
    const svcFiles = files.filter((f) => fileOwner.get(f.rel) === cand.dir);
    const svcConf = config.services?.[cand.name] ?? config.services?.[cand.id] ?? config.services?.[cand.packageName ?? ''];
    const serviceId = `svc:${cand.id}`;
    const node = g.addNode({
      id: serviceId,
      kind: 'service',
      name: cand.name,
      displayName: svcConf?.displayName ?? humanize(cand.packageName?.replace(/^@[^/]+\//, '') ?? cand.name),
      description: svcConf?.description ?? cand.description,
      path: cand.dir || '.',
      meta: { languages: cand.languages, manifests: cand.manifests, compose: cand.compose?.serviceName },
    });
    const sctx: ServiceCtx = {
      cand,
      node,
      files: [],
      endpoints: [],
      httpCalls: [],
      messaging: [],
      tables: [],
      envKeys: new Set(),
      capabilities: new Set(),
      ports: new Set(),
      aliases: aliasesFor([cand.name, cand.id, cand.packageName ?? '', path.basename(cand.dir), cand.compose?.serviceName ?? '']),
      moduleOfFile: new Map(),
      functionIds: new Map(),
    };
    ctx.services.push(sctx);

    // source root
    const srcRoot = SRC_ROOTS.map((s) => (cand.dir ? `${cand.dir}/${s}` : s)).find((p) => exists(path.join(root, p))) ?? cand.dir;

    // ---- code files
    const codeFiles = svcFiles.filter((f) => CODE_EXT.has(f.ext) && !isTestFile(f.rel) && !isGeneratedFile(f.rel));
    for (const f of codeFiles) {
      const text = readText(f.abs);
      if (!text) continue;
      fileCount++;
      if (fileCount % 200 === 0) progress(`Analyzing code... (${fileCount} files)`);
      let facts: FileFacts;
      if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(f.ext)) facts = analyzeTsFile(f.rel, text);
      else facts = analyzeGenericFile(f.rel, text, f.ext);
      sctx.files.push(facts);
      // module = first dir under srcRoot (for JVM projects: first package segment after the common package root)
      let relToSrc = f.rel.startsWith(srcRoot + '/') ? f.rel.slice(srcRoot.length + 1) : f.rel.startsWith(cand.dir + '/') ? f.rel.slice(cand.dir.length + 1) : f.rel;
      const jvm = relToSrc.match(/^(?:main|test)\/(?:java|kotlin|scala)\/(.+)$/);
      if (jvm) relToSrc = jvm[1].slice(jvmPackageRoot(codeFiles, cand.dir, srcRoot).length);
      const parts = relToSrc.split('/');
      const moduleName = parts.length > 1 ? parts[0] : '(root)';
      const moduleId = `mod:${cand.id}:${slug(moduleName)}`;
      sctx.moduleOfFile.set(f.rel, moduleId);
    }

    // apply router mounts (express app.use('/x', router))
    applyMounts(sctx, root);

    // ---- build structural nodes
    buildStructure(g, sctx, srcRoot);

    // ---- endpoints
    for (const ff of sctx.files) {
      for (const ep of ff.endpoints) {
        const epId = `ep:${cand.id}:${slug(`${ep.method} ${ep.path}`)}`;
        const epNode = g.addNode({
          id: epId,
          kind: 'endpoint',
          name: `${ep.method} ${ep.path}`,
          displayName: `${ep.method} ${ep.path}`,
          source: { file: ff.file, line: ep.line },
          meta: { method: ep.method, path: ep.path, handler: ep.handler, protocol: ep.protocol ?? 'REST' },
        });
        g.addEdge('HAS_ENDPOINT', serviceId, epId);
        sctx.endpoints.push({ ...ep, nodeId: epId, file: ff.file });
        if (ep.protocol === 'WEBSOCKET') sctx.capabilities.add('ws');
        if (ep.protocol === 'GRPC') sctx.capabilities.add('grpc');
        // link door to its handler machine when known
        if (ep.handler) {
          const fnName = ep.handler.split('.').pop()!;
          const ids = sctx.functionIds.get(fnName) ?? [];
          if (ids.length === 1) epNode.meta.handlerId = ids[0];
          else if (ids.length > 1) {
            // overloads / same name in several classes: the one declared in this file right after the annotation
            const cands = ids.map((id) => g.getNode(id)!).filter((n) => n.source?.file === ff.file && (n.meta.qualified === ep.handler || !ep.handler!.includes('.')) && (n.source?.line ?? 0) >= ep.line).sort((a, b) => (a.source!.line ?? 0) - (b.source!.line ?? 0));
            if (cands.length) epNode.meta.handlerId = cands[0].id;
          }
        }
        if (!epNode.meta.handlerId && (ep as any).machineName) {
          const ids = sctx.functionIds.get((ep as any).machineName);
          if (ids?.length) epNode.meta.handlerId = ids[0];
        }
      }
      for (const c of ff.httpCalls) sctx.httpCalls.push({ ...c, file: ff.file });
      for (const m of ff.messaging) sctx.messaging.push({ ...m, file: ff.file });
      for (const t of ff.tables) sctx.tables.push({ ...t, file: ff.file });
      for (const e of ff.envRefs) sctx.envKeys.add(e.key);
      for (const c of ff.capabilities) sctx.capabilities.add(c);
    }

    // ---- service URLs in config files (Spring Cloud Gateway routes lb://x, Feign/RestTemplate base urls, http://other-service:port)
    for (const f of svcFiles) {
      if (!/\.(ya?ml|properties)$/i.test(f.rel) || /docker-compose|compose\.ya?ml|k8s|kubernetes|helm|\.github/i.test(f.rel)) continue;
      const text = readText(f.abs);
      text.split(/\r?\n/).forEach((line, i) => {
        for (const m of line.matchAll(/(?:lb|https?):\/\/([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*)(?::(\d+))?(\/[^\s"',]*)?/gi)) {
          const host = m[1];
          if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|schemas?|www|xmlns|maven|apache|spring|springframework|github|example|json-schema)$/i.test(host) || /\.(org|com|io|net)$/i.test(host) && /schema|xmlns|maven|w3|apache|springframework|json/i.test(line)) continue;
          sctx.httpCalls.push({ method: 'ANY', url: `http://${host}${m[2] ? ':' + m[2] : ''}${m[3] ?? ''}`, line: i + 1, file: f.rel, evidence: 'config' });
        }
      });
      // API gateway route table: incoming prefix → downstream service (doors are expanded once every service is known)
      if (/\.ya?ml$/i.test(f.rel) && !isTestFile(f.rel)) {
        const routes = parseGatewayRoutes(f.rel, text);
        if (routes.length) {
          (sctx.gatewayRoutes ??= []).push(...routes);
          for (const r of routes) sctx.httpCalls.push({ method: 'PROXY', url: r.targetUrl, line: r.line, file: f.rel, evidence: 'config', proxyPrefix: r.prefix } as any);
        }
      }
    }

    // ---- OpenAPI specs inside the service dir
    const specFiles = svcFiles.filter((f) => /(^|\/)(openapi|swagger|api)[^/]*\.(ya?ml|json)$/i.test(f.rel) || /(^|\/)(openapi|swagger)\.(ya?ml|json)$/i.test(f.rel));
    for (const sf of specFiles) {
      const spec = parseOpenApi(sf.abs);
      if (!spec) continue;
      const docId = `doc:${slug(sf.rel)}`;
      g.addNode({ id: docId, kind: 'document', name: path.basename(sf.rel), displayName: spec.title ?? path.basename(sf.rel), path: sf.rel, meta: { type: 'api', kind: 'openapi', version: spec.version } });
      g.addEdge('DOCUMENTED_BY', serviceId, docId);
      for (const ep of spec.endpoints) {
        const existing = sctx.endpoints.find((e) => e.method === ep.method && normalizePath(e.path) === normalizePath(ep.path));
        const epId = existing?.nodeId ?? `ep:${cand.id}:${slug(`${ep.method} ${ep.path}`)}`;
        const epNode = g.addNode({ id: epId, kind: 'endpoint', name: `${ep.method} ${ep.path}`, displayName: `${ep.method} ${ep.path}`, meta: { method: ep.method, path: ep.path, protocol: 'REST' } });
        Object.assign(epNode.meta, { summary: ep.summary, operationId: ep.operationId, input: ep.input, output: ep.output, auth: ep.auth, spec: sf.rel });
        if (!epNode.description && ep.summary) epNode.description = ep.summary;
        g.addEdge('HAS_ENDPOINT', serviceId, epId);
        if (existing) {
          existing.input = ep.input;
          existing.output = ep.output;
        } else sctx.endpoints.push({ method: ep.method, path: ep.path, line: 0, nodeId: epId, file: sf.rel, input: ep.input, output: ep.output, protocol: 'REST' });
      }
      for (const s of spec.schemas) addObject(g, sctx, s.name, s.fields, { file: sf.rel }, 'openapi', s.description);
    }
    // ---- objects from code
    for (const ff of sctx.files) {
      for (const t of ff.types) {
        const inObjDir = OBJECT_DIR_RE.test(ff.file);
        if (t.kind === 'model' || t.kind === 'enum' && inObjDir || ((t.kind === 'interface' || t.kind === 'type' || t.kind === 'class') && (inObjDir || OBJECT_NAME_RE.test(t.name)))) {
          if (t.fields.length === 0 && t.kind !== 'model') continue;
          addObject(g, sctx, t.name, t.fields, { file: ff.file, line: t.line, endLine: t.endLine }, t.kind, undefined, { generated: t.generated, columns: t.columns });
        }
      }
    }
    // ---- config / control room
    const configEntries: ConfigEntry[] = [];
    for (const f of svcFiles) {
      const base = path.basename(f.rel);
      if (/^\.env(\.example|\.sample|\.template|\.dist)?$/.test(base) || /^env\.example$/.test(base)) configEntries.push(...parseEnvFile(f.rel, readText(f.abs)));
      else if (/^(config|application|settings|appsettings)[.\w-]*\.(json|ya?ml)$/i.test(base) && !/tsconfig|package|eslint|prettier|jest|vite|babel|nodemon|renovate|lint/i.test(base)) configEntries.push(...parseConfigObject(f.rel, readText(f.abs)).slice(0, 80));
    }
    const knownKeys = new Set(configEntries.map((c) => c.key));
    for (const k of sctx.envKeys) if (!knownKeys.has(k)) configEntries.push({ key: k, secret: /(secret|password|passwd|token|api[_-]?key|private|credential)/i.test(k), source: { file: '', line: 0 } });
    if (cand.compose?.env) for (const [k, v] of Object.entries(cand.compose.env)) {
      const e = configEntries.find((c) => c.key === k);
      const secret = /(secret|password|passwd|token|api[_-]?key|private|credential)/i.test(k);
      if (e) { if (!e.value && !secret) e.value = v; }
      else configEntries.push({ key: k, value: secret ? '••••••••' : v, secret, source: { file: discovery.composeFile ?? 'docker-compose.yml', line: 0 } });
    }
    for (const c of configEntries) if (c.key === 'PORT' && c.value) sctx.ports.add(String(c.value));
    for (const p of cand.compose?.ports ?? []) sctx.ports.add(String(p).split(':')[0]);
    if (configEntries.length) {
      const cfgId = `cfg:${cand.id}`;
      g.addNode({ id: cfgId, kind: 'config', name: `${cand.name} config`, displayName: 'Control Room', meta: { entries: configEntries.sort((a, b) => a.key.localeCompare(b.key)).slice(0, 200), environment: guessEnvironment(configEntries) } });
      g.addEdge('HAS_CONFIG', serviceId, cfgId);
    }
    // ---- docs inside service dir
    for (const f of svcFiles) {
      if (!isDocFile(f.rel)) continue;
      const rel = f.rel;
      const depth = rel.slice(cand.dir ? cand.dir.length + 1 : 0).split('/').length;
      if (depth > 3) continue;
      addDocument(g, serviceId, rel, readText(f.abs));
    }
    for (const d of svcConf?.docs ?? []) {
      const id = `doc:url:${slug(d.url)}`;
      g.addNode({ id, kind: 'document', name: d.title, displayName: d.title, meta: { url: d.url, type: d.type ?? classifyDocType(d.title), external: true } });
      g.addEdge('DOCUMENTED_BY', serviceId, id);
    }
    // ---- schema files inside service
    for (const f of svcFiles) collectSchema(ctx, f, cand.dir, sctx);
    // ---- kind
    const hasIndexHtml = svcFiles.some((f) => (/(^|\/)index\.html$/.test(f.rel) && !/(^|\/)(public|static|resources|templates|dist|build)\//.test(f.rel)) || /(^|\/)(vite|next|nuxt|angular|svelte)\.config\./.test(f.rel));
    const hasMain = svcFiles.some((f) => /(^|\/)(main|server|app|cmd\/[^/]+\/main)\.(ts|js|py|go|java|kt|rs)$/.test(f.rel));
    node.serviceKind = classifyServiceKind({
      name: cand.name,
      npmDeps: cand.npmDeps,
      pyDeps: cand.pyDeps,
      goDeps: cand.goDeps,
      javaDeps: cand.javaDeps,
      endpoints: sctx.endpoints.length,
      consumes: sctx.messaging.filter((m) => m.op === 'consume').length,
      produces: sctx.messaging.filter((m) => m.op === 'produce').length,
      httpCalls: sctx.httpCalls.length,
      hasIndexHtml,
      hasMain,
      capabilities: sctx.capabilities,
      configKind: svcConf?.kind,
      dir: cand.dir,
      usesDb: sctx.capabilities.has('db') || sctx.tables.length > 0,
    });
    if (svcConf?.status) node.status = svcConf.status as GraphNode['status'];
    if (svcConf?.style) node.meta.style = svcConf.style;
    node.meta.loc = sctx.files.reduce((a, f) => a + f.loc, 0);
    node.meta.files = sctx.files.length;
    node.meta.capabilities = [...sctx.capabilities];
    node.meta.deps = [...cand.npmDeps, ...cand.pyDeps, ...cand.goDeps, ...cand.javaDeps].slice(0, 100);
    if (cand.compose?.serviceName) node.tags.push('docker');
    if (/(^|[-_.])(old|legacy|deprecated)([-_.]|$)/i.test(cand.name)) node.tags.push('legacy');
  }

  // ------------------------------------------------------------ repo-level docs, specs, schemas
  progress('Reading blueprints...');
  const EXAMPLE_DIR = /(^|\/)(examples?|samples?|fixtures?|testdata|__fixtures__|demo|demos|templates?)\//i;
  const rootDocs = unowned.filter((f) => isDocFile(f.rel) && f.rel.split('/').length <= 3 && !EXAMPLE_DIR.test(f.rel));
  for (const f of rootDocs) {
    const target = matchDocToService(ctx, f.rel) ?? 'system';
    addDocument(g, target, f.rel, readText(f.abs));
  }
  for (const d of config.docs ?? []) {
    const id = `doc:url:${slug(d.url)}`;
    g.addNode({ id, kind: 'document', name: d.title, displayName: d.title, meta: { url: d.url, type: d.type ?? classifyDocType(d.title), external: true } });
    g.addEdge('DOCUMENTED_BY', 'system', id);
  }
  for (const f of unowned) {
    if (EXAMPLE_DIR.test(f.rel)) continue; // example/fixture repos are not part of this system
    if (/(^|\/)(openapi|swagger)[^/]*\.(ya?ml|json)$/i.test(f.rel)) {
      const spec = parseOpenApi(f.abs);
      if (!spec) continue;
      const target = matchDocToService(ctx, f.rel + ' ' + (spec.title ?? '')) ?? 'system';
      const docId = `doc:${slug(f.rel)}`;
      g.addNode({ id: docId, kind: 'document', name: path.basename(f.rel), displayName: spec.title ?? path.basename(f.rel), path: f.rel, meta: { type: 'api', kind: 'openapi' } });
      g.addEdge('DOCUMENTED_BY', target, docId);
      const sctx = ctx.services.find((s) => s.node.id === target);
      if (sctx) {
        for (const ep of spec.endpoints) {
          const existing = sctx.endpoints.find((e) => e.method === ep.method && normalizePath(e.path) === normalizePath(ep.path));
          const epId = existing?.nodeId ?? `ep:${sctx.cand.id}:${slug(`${ep.method} ${ep.path}`)}`;
          const epNode = g.addNode({ id: epId, kind: 'endpoint', name: `${ep.method} ${ep.path}`, displayName: `${ep.method} ${ep.path}`, meta: { method: ep.method, path: ep.path, protocol: 'REST' } });
          Object.assign(epNode.meta, { summary: ep.summary, input: ep.input, output: ep.output, auth: ep.auth, spec: f.rel });
          g.addEdge('HAS_ENDPOINT', target, epId);
          if (existing) Object.assign(existing, { input: ep.input, output: ep.output });
          else sctx.endpoints.push({ method: ep.method, path: ep.path, line: 0, nodeId: epId, file: f.rel, input: ep.input, output: ep.output, protocol: 'REST' });
        }
        for (const s of spec.schemas) addObject(g, sctx, s.name, s.fields, { file: f.rel }, 'openapi', s.description);
      }
    }
    collectSchema(ctx, f, '', undefined);
  }

  // ------------------------------------------------------------ storage facilities
  progress('Mapping storage...');
  buildStorage(g, ctx);

  // ------------------------------------------------------------ connections
  expandGatewayRoutes(g, ctx);
  progress('Mapping dependencies...');
  resolveConnections(g, ctx);

  // ------------------------------------------------------------ domains / districts
  progress('Building architecture...');
  assignDomains(g, ctx, config);

  // ------------------------------------------------------------ status
  for (const n of [...g.nodesOfKind('service'), ...g.nodesOfKind('database'), ...g.nodesOfKind('broker')]) {
    const inbound = g.edgesTo(n.id).filter((e) => e.kind === 'DEPENDS_ON' || e.kind === 'CONSUMES');
    const outbound = g.edgesFrom(n.id).filter((e) => e.kind === 'DEPENDS_ON' || e.kind === 'PRODUCES');
    n.meta.inbound = inbound.length;
    n.meta.outbound = outbound.length;
    if (inbound.length + outbound.length === 0 && n.status === 'ok') n.status = 'isolated';
    if (n.tags.includes('legacy') && n.status === 'ok') n.status = 'deprecated';
  }
  // summary counters
  for (const s of ctx.services) {
    const n = s.node;
    n.meta.summary = {
      endpoints: g.edgesFrom(n.id, 'HAS_ENDPOINT').length,
      objects: g.edgesFrom(n.id, 'HAS_OBJECT').length,
      dependencies: new Set(g.edgesFrom(n.id, 'DEPENDS_ON').map((e) => e.to)).size,
      dependents: new Set(g.edgesTo(n.id, 'DEPENDS_ON').map((e) => e.from)).size,
      tables: g.edgesFrom(n.id, 'READS_WRITES').length,
      documents: g.edgesFrom(n.id, 'DOCUMENTED_BY').length,
      modules: g.children(n.id, 'module').length,
      classes: g.children(n.id, 'module').reduce((a, m) => a + g.children(m.id, 'class').length, 0),
      functions: g.nodesOfKind('function').filter((f) => f.id.startsWith(`fn:${s.cand.id}:`)).length,
    };
  }

  if (opts.ai) {
    progress('Refining semantics with AI...');
    try {
      await refineWithAI(g);
    } catch (e) {
      g.warnings.push(`AI refinement skipped: ${(e as Error).message}`);
    }
  }

  progress('Generating world...');
  return g.toGraph();
}

// ====================================================================== helpers

function aliasesFor(names: string[]): Set<string> {
  const out = new Set<string>();
  for (let n of names) {
    if (!n) continue;
    n = n.replace(/^@[^/]+\//, '').toLowerCase();
    out.add(n.replace(/[^a-z0-9]/g, ''));
    const stripped = n.replace(/[-_.]?(service|svc|api|server|engine|app|worker|ms|microservice|backend|srv)$/g, '').replace(/^(svc|service|api)[-_.]?/, '');
    if (stripped) out.add(stripped.replace(/[^a-z0-9]/g, ''));
  }
  out.delete('');
  return out;
}

/** Common package prefix of all JVM sources in a service (e.g. org/acme/customers/), so modules become web/, model/, … */
const jvmRootCache = new Map<string, string>();
function jvmPackageRoot(files: FileEntry[], dir: string, srcRoot: string): string {
  const key = dir + '|' + srcRoot;
  if (jvmRootCache.has(key)) return jvmRootCache.get(key)!;
  const rels = files.map((f) => (f.rel.startsWith(srcRoot + '/') ? f.rel.slice(srcRoot.length + 1) : f.rel)).map((r) => r.match(/^main\/(?:java|kotlin|scala)\/(.+)$/)?.[1]).filter((x): x is string => !!x);
  let prefix = '';
  if (rels.length) {
    const partsList = rels.map((r) => r.split('/').slice(0, -1));
    const first = partsList[0];
    const common: string[] = [];
    for (let i = 0; i < first.length; i++) {
      if (partsList.every((p) => p[i] === first[i])) common.push(first[i]);
      else break;
    }
    // keep at least one level of structure below the root when everything shares the same deep package
    prefix = common.length ? common.join('/') + '/' : '';
  }
  jvmRootCache.set(key, prefix);
  return prefix;
}

function isTestFile(rel: string): boolean {
  return /(^|\/)(__tests__|__mocks__|tests?|spec|e2e|fixtures|testdata)\//.test(rel) || /\.(test|spec|e2e|stories)\.[a-z]+$/.test(rel) || /_test\.go$/.test(rel) || /(^|\/)test_[^/]+\.py$/.test(rel) || /Test\.java$/.test(rel);
}
function isGeneratedFile(rel: string): boolean {
  return /\.(d\.ts|min\.js|bundle\.js|pb\.go|pb\.ts|_pb2\.py|generated\.ts)$/.test(rel) || /(^|\/)(migrations|generated|__generated__|gen|proto\/gen)\//.test(rel);
}
function isDocFile(rel: string): boolean {
  return /\.(md|mdx|rst|adoc|txt|pdf)$/i.test(rel) && !/(^|\/)(CHANGELOG|LICENSE|CODE_OF_CONDUCT|node_modules)/i.test(rel) && !/requirements.*\.txt$/i.test(rel);
}
function normalizePath(p: string): string {
  return p.replace(/\{[^}]+\}|:[A-Za-z0-9_]+|<[^>]+>/g, '*').replace(/\/+$/, '') || '/';
}
function guessEnvironment(entries: ConfigEntry[]): string | undefined {
  const e = entries.find((c) => /^(NODE_ENV|ENV|ENVIRONMENT|APP_ENV|STAGE|SPRING_PROFILES_ACTIVE)$/i.test(c.key));
  return e?.value;
}

function addInfraNode(g: GraphBuilder, inf: InfraCandidate): GraphNode {
  const kind = inf.kind === 'broker' ? 'broker' : inf.kind === 'gateway' ? 'service' : 'database';
  const id = `${kind === 'service' ? 'svc' : kind === 'broker' ? 'broker' : 'db'}:${inf.id}`;
  return g.addNode({
    id,
    kind,
    name: inf.name,
    displayName: humanize(inf.name),
    serviceKind: kind === 'broker' ? 'broker' : kind === 'database' ? 'database' : 'gateway',
    meta: { tech: inf.tech, image: inf.image, compose: inf.name, cache: inf.kind === 'cache' },
    tags: ['docker'],
  });
}

function applyMounts(sctx: ServiceCtx, root: string) {
  const byFile = new Map(sctx.files.map((f) => [f.file, f as TsFileFacts]));
  for (const ff of sctx.files as TsFileFacts[]) {
    if (!ff.mounts?.length) continue;
    for (const m of ff.mounts) {
      const spec = ff.bindings?.[m.ident.split('.')[0]] ?? ff.bindings?.[m.ident];
      if (!spec || !spec.startsWith('.')) continue;
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(ff.file), spec));
      const stem = base.replace(/\.(js|mjs|cjs|jsx)$/, '');
      const target = [base, stem + '.ts', stem + '.tsx', stem + '.js', stem + '.mjs', stem + '/index.ts', stem + '/index.js'].map((p) => byFile.get(p)).find(Boolean);
      if (!target) continue;
      for (const ep of target.endpoints) {
        if ((ep as any)._mounted) continue;
        const oldPath = ep.path;
        ep.path = ('/' + [m.prefix, ep.path].join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
        (ep as any)._mounted = true;
        if (ep.handler === `handler ${ep.method} ${oldPath}`) {
          const fn = target.functions.find((f) => f.name === ep.handler);
          const oldName = ep.handler;
          ep.handler = `handler ${ep.method} ${ep.path}`;
          if (fn) fn.name = ep.handler;
          for (const c of target.calls) if (c.caller === oldName) c.caller = ep.handler;
        }
      }
    }
  }
}

function buildStructure(g: GraphBuilder, s: ServiceCtx, srcRoot: string) {
  const serviceId = s.node.id;
  const modules = new Map<string, { id: string; name: string; files: FileFacts[] }>();
  for (const ff of s.files) {
    const modId = s.moduleOfFile.get(ff.file)!;
    const name = modId.split(':').pop()!;
    if (!modules.has(modId)) modules.set(modId, { id: modId, name: name === 'root' ? '(root)' : name, files: [] });
    modules.get(modId)!.files.push(ff);
  }
  const roomIds = new Set<string>();
  for (const mod of modules.values()) {
    const modLoc = mod.files.reduce((a, f) => a + f.loc, 0);
    const modPath = mod.name === '(root)' ? srcRoot || s.cand.dir || '.' : `${srcRoot ? srcRoot + '/' : ''}${mod.name}`;
    g.addNode({ id: mod.id, kind: 'module', name: mod.name, displayName: mod.name === '(root)' ? 'Root' : humanize(mod.name), path: modPath, meta: { loc: modLoc, files: mod.files.length } });
    g.contains(serviceId, mod.id);
    for (const ff of mod.files) {
      // classes -> rooms
      for (const c of ff.classes) {
        let roomId = `cls:${s.cand.id}:${slug(c.name)}`;
        if (roomIds.has(roomId)) roomId = `cls:${s.cand.id}:${slug(c.name)}:${slug(ff.file)}`;
        roomIds.add(roomId);
        g.addNode({ id: roomId, kind: 'class', name: c.name, displayName: c.name, path: ff.file, source: { file: ff.file, line: c.line, endLine: c.endLine }, meta: { decorators: c.decorators, extends: c.extends, methods: c.methods.length, roomType: 'class' } });
        g.contains(mod.id, roomId);
        for (const m of c.methods) addFunction(g, s, roomId, `${c.name}.${m.name}`, m.name, ff.file, m.line, m.endLine, m.params, m);
      }
      // top-level functions (and inline endpoint handlers) -> room per file
      const inlineHandlers = ff.endpoints.filter((ep) => !ep.handler || !/^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*$/.test(ep.handler) || !ff.classes.some((c) => ep.handler!.startsWith(c.name + '.')));
      if (ff.functions.length || inlineHandlers.length) {
        const fileRoom = `file:${s.cand.id}:${slug(ff.file)}`;
        g.addNode({ id: fileRoom, kind: 'class', name: path.basename(ff.file), displayName: path.basename(ff.file), path: ff.file, source: { file: ff.file, line: 1, endLine: ff.loc }, meta: { roomType: 'file', functions: ff.functions.length, loc: ff.loc } });
        g.contains(mod.id, fileRoom);
        for (const f of ff.functions) addFunction(g, s, fileRoom, f.name, f.name, ff.file, f.line, f.endLine, f.params, f);
        for (const ep of inlineHandlers) {
          if (ff.classes.length && ep.handler) continue; // Nest-style: method already a machine
          const name = `${ep.method} ${ep.path}`;
          if (ff.functions.some((f) => f.line === ep.line)) continue;
          addFunction(g, s, fileRoom, `handler ${name}`, name, ff.file, ep.line, ep.line, undefined);
          (ep as any).machineName = name;
        }
      }
    }
  }
  // IMPORTS between modules (internal corridors)
  const fileSet = new Set(s.files.map((f) => f.file));
  for (const ff of s.files) {
    const fromMod = s.moduleOfFile.get(ff.file)!;
    for (const imp of ff.imports) {
      if (!imp.spec.startsWith('.')) continue;
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(ff.file), imp.spec));
      const stem = base.replace(/\.(js|mjs|cjs|jsx)$/, '');
      const target = [base, stem + '.ts', stem + '.tsx', stem + '.js', stem + '.mjs', stem + '.py', stem + '/index.ts', stem + '/index.js', stem + '/__init__.py'].find((p) => fileSet.has(p));
      if (!target) continue;
      const toMod = s.moduleOfFile.get(target)!;
      if (toMod !== fromMod) g.addEdge('IMPORTS', fromMod, toMod, { protocol: 'INTERNAL', meta: { evidence: 'import' } });
    }
  }
  // CALLS between functions. Resolution order:
  //   1. receiver with a declared type (`ownerRepository.findById`) → that class's method; a Spring-Data style
  //      repository without such a method gets a synthetic machine (`OwnerRepository.findById()`) that reads/writes
  //      the entity's table — this is what makes Controller → Repository → DB visible in a Voyage.
  //   2. bare / this. calls → a method of the enclosing class, else the unique function with that name.
  //   3. receiver of unknown / foreign type → no guess (this is where the old name-only matching produced false roads).
  const classByName = new Map<string, { fact: ClassFact; file: string; roomId: string }>();
  for (const ff of s.files) for (const c of ff.classes) if (!classByName.has(c.name)) classByName.set(c.name, { fact: c, file: ff.file, roomId: `cls:${s.cand.id}:${slug(c.name)}` });
  const qualifiedIds = new Map<string, string>();
  for (const [name, ids] of s.functionIds) for (const id of ids) { const q = g.getNode(id)?.meta.qualified as string | undefined; if (q) qualifiedIds.set(q, id); void name; }
  const REPO_READ = /^(find|get|read|load|fetch|search|query|select|count|exists|list|stream|contains|is)/;
  const REPO_WRITE = /^(save|insert|create|update|delete|remove|persist|merge|store|put|upsert|flush|write|add|modify|patch|increment|decrement|clear|refresh|batch|drop)/;
  const repoMachine = (cls: { fact: ClassFact; file: string; roomId: string }, method: string): string => {
    const qualified = `${cls.fact.name}.${method}`;
    const existing = qualifiedIds.get(qualified);
    if (existing) return existing;
    const op = REPO_WRITE.test(method) ? 'write' : REPO_READ.test(method) ? 'read' : 'unknown';
    const entity = cls.fact.repositoryOf && cls.fact.repositoryOf !== '?' ? cls.fact.repositoryOf : undefined;
    const table = entity ? classByName.get(entity)?.fact.table ?? entity : undefined;
    const id = `fn:${s.cand.id}:${slug(cls.file)}:${slug(qualified)}:${cls.fact.line}`;
    g.addNode({ id, kind: 'function', name: method, displayName: `${method}()`, path: cls.file, source: { file: cls.file, line: cls.fact.line, endLine: cls.fact.endLine }, meta: { qualified, repository: cls.fact.name, entity, table, dbOp: op, inherited: true, paramTypes: op === 'write' && entity ? [entity] : undefined, returnType: entity, description: `${cls.fact.name} inherits ${method}() from Spring Data — ${op === 'write' ? 'writes' : op === 'read' ? 'reads' : 'accesses'} ${table ?? 'its table'}` } });
    g.contains(cls.roomId, id);
    qualifiedIds.set(qualified, id);
    (s.functionIds.get(method) ?? s.functionIds.set(method, []).get(method)!).push(id);
    if (table) s.tables.push({ name: table, op, file: cls.file, line: cls.fact.line, fnId: id });
    return id;
  };
  // repository methods declared in the interface (`List<Visit> findByPetId(int)`) also access the table
  for (const [, cls] of classByName) {
    if (!cls.fact.repositoryOf) continue;
    const entity = cls.fact.repositoryOf !== '?' ? cls.fact.repositoryOf : undefined;
    const table = entity ? classByName.get(entity)?.fact.table ?? entity : undefined;
    for (const m of cls.fact.methods) {
      const id = qualifiedIds.get(`${cls.fact.name}.${m.name}`);
      if (!id) continue;
      const op = REPO_WRITE.test(m.name) ? 'write' : REPO_READ.test(m.name) ? 'read' : 'unknown';
      const n = g.getNode(id)!;
      Object.assign(n.meta, { repository: cls.fact.name, entity, table, dbOp: op });
      if (table) s.tables.push({ name: table, op, file: cls.file, line: m.line, fnId: id });
    }
  }
  let calls = 0;
  for (const ff of s.files) {
    const enclosing = (fnName: string, line: number) => ff.classes.find((c) => c.methods.some((m) => m.name === fnName && m.line <= line && line <= Math.max(m.endLine, m.line)));
    for (const c of ff.calls) {
      if (calls > 3000) break;
      const fromIds = s.functionIds.get(c.caller) ?? [];
      const from = fromIds.find((id) => id.includes(slug(ff.file)) && (g.getNode(id)?.source?.line ?? 0) <= c.line && c.line <= (g.getNode(id)?.source?.endLine ?? Infinity)) ?? fromIds.find((id) => id.includes(slug(ff.file))) ?? fromIds[0];
      if (!from) continue;
      let to: string | undefined;
      if (c.receiverType) {
        const cls = classByName.get(c.receiverType.replace(/^[\w.]*\./, ''));
        if (cls) {
          to = qualifiedIds.get(`${cls.fact.name}.${c.callee}`);
          if (!to && cls.fact.repositoryOf) to = repoMachine(cls, c.callee);
        } else if (/Repository$|Dao$|Store$|Mapper$/.test(c.receiverType) && s.functionIds.get(c.callee)?.length === 1) {
          to = s.functionIds.get(c.callee)![0];
        }
        // typed receiver of a class outside this service (framework / library object): no edge
      } else if (c.receiver === undefined) {
        const own = enclosing(c.caller, c.line);
        to = own ? qualifiedIds.get(`${own.name}.${c.callee}`) : undefined;
        if (!to) {
          const toIds = s.functionIds.get(c.callee) ?? [];
          if (toIds.length === 1) to = toIds[0];
        }
      } else if (c.receiver !== '?' && !/^(java|kotlin|scala|csharp)$/.test(ff.lang)) {
        // untyped receiver in a dynamic language: keep the old unique-name behaviour
        const toIds = s.functionIds.get(c.callee) ?? [];
        if (toIds.length === 1) to = toIds[0];
      }
      if (!to || from === to) continue;
      g.addEdge('CALLS', from, to, { protocol: 'INTERNAL', meta: { source: { file: ff.file, line: c.line }, receiver: c.receiver, receiverType: c.receiverType } });
      calls++;
    }
  }
}

function addFunction(g: GraphBuilder, s: ServiceCtx, roomId: string, qualified: string, name: string, file: string, line: number, endLine: number, params?: string[], flow?: { paramTypes?: string[]; returnType?: string; writes?: string[]; writeValues?: Record<string, string>; reads?: string[]; objects?: string[] }) {
  const id = `fn:${s.cand.id}:${slug(file)}:${slug(qualified)}:${line}`;
  g.addNode({ id, kind: 'function', name, displayName: name.startsWith('handler ') ? name : `${name}()`, path: file, source: { file, line, endLine }, meta: { qualified, params, ...(flow ?? {}) } });
  g.contains(roomId, id);
  const arr = s.functionIds.get(name) ?? [];
  arr.push(id);
  s.functionIds.set(name, arr);
}

function addObject(g: GraphBuilder, s: ServiceCtx, name: string, fields: string[], source: { file: string; line?: number; endLine?: number }, kind: string, description?: string, extra?: { generated?: string[]; columns?: Record<string, string> }) {
  const id = `obj:${s.cand.id}:${slug(name)}`;
  const n = g.addNode({ id, kind: 'object', name, displayName: name, description, path: source.file, source: source as any, meta: { fields, kind } });
  if (n.meta.fields && (n.meta.fields as string[]).length < fields.length) n.meta.fields = fields;
  if (extra?.generated?.length) n.meta.generated = [...new Set([...((n.meta.generated as string[] | undefined) ?? []), ...extra.generated])];
  if (extra?.columns && Object.keys(extra.columns).length) n.meta.columns = { ...((n.meta.columns as Record<string, string> | undefined) ?? {}), ...extra.columns };
  g.addEdge('HAS_OBJECT', s.node.id, id);
}

function addDocument(g: GraphBuilder, targetId: string, rel: string, text: string) {
  const id = `doc:${slug(rel)}`;
  const base = path.basename(rel);
  const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? humanize(base.replace(/\.[a-z]+$/i, ''));
  const type = classifyDocType(base + ' ' + rel + ' ' + title);
  const excerpt = text
    .replace(/^#.*$/gm, '')
    .replace(/[`*_>#\[\]]/g, '')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 20)
    .slice(0, 3)
    .join(' ')
    .slice(0, 400);
  g.addNode({ id, kind: 'document', name: base, displayName: title.slice(0, 80), path: rel, description: excerpt || undefined, meta: { type, lines: text.split('\n').length } });
  g.addEdge('DOCUMENTED_BY', targetId, id);
}

function matchDocToService(ctx: AnalysisContext, text: string): string | undefined {
  const t = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  let best: { id: string; score: number } | undefined;
  for (const s of ctx.services) {
    let score = 0;
    for (const a of s.aliases) {
      if (a.length < 3) continue;
      if (t.replace(/\s/g, '').includes(a)) score = Math.max(score, a.length);
    }
    if (score && (!best || score > best.score)) best = { id: s.node.id, score };
  }
  return best?.id;
}

function collectSchema(ctx: AnalysisContext, f: FileEntry, ownerDir: string, sctx?: ServiceCtx) {
  const rel = f.rel;
  if (/\.sql$/i.test(rel) && !/(^|\/)(seed|seeds|data|fixtures)\//i.test(rel)) {
    const tables = parseSqlSchema(rel, readText(f.abs));
    for (const t of tables) ctx.schemaTables.push({ table: t, ownerDir, dbHint: dbHintFromPath(rel) });
    if (tables.length && sctx) sctx.capabilities.add('db');
  } else if (/schema\.prisma$/.test(rel)) {
    const { tables, datasource } = parsePrismaSchema(rel, readText(f.abs));
    for (const t of tables) ctx.schemaTables.push({ table: t, ownerDir, dbHint: datasource ?? dbHintFromPath(rel) });
    if (sctx) {
      sctx.capabilities.add('db');
      sctx.dbTech = datasource;
    }
  }
}
function dbHintFromPath(rel: string): string | undefined {
  const m = rel.match(/(postgres|pg|mysql|maria|sqlite|mongo)/i);
  return m?.[1].toLowerCase();
}

/** Create database / table / column nodes and attach schema tables to the right facility. */
function buildStorage(g: GraphBuilder, ctx: AnalysisContext) {
  const dbs = ctx.infra.filter((i) => i.node.kind === 'database');
  const dbForService = (s: ServiceCtx): InfraCtx | undefined => {
    // env values referencing a db host name
    const env = { ...(s.cand.compose?.env ?? {}) };
    for (const db of dbs) {
      for (const v of Object.values(env)) if (v && new RegExp(`(^|[@/:])${escapeRe(db.cand.name)}([:/]|$)`).test(v)) return db;
    }
    for (const dep of s.cand.compose?.dependsOn ?? []) {
      const db = dbs.find((d) => d.cand.name === dep && !d.cand.env.__cache);
      if (db) return db;
    }
    for (const db of dbs) if ([...db.aliases].some((a) => [...s.aliases].some((sa) => a.startsWith(sa) && a !== sa))) return db;
    return undefined;
  };
  // schema tables -> db
  for (const st of ctx.schemaTables) {
    const owner = ctx.services.find((s) => s.cand.dir === st.ownerDir);
    let db = owner ? dbForService(owner) : undefined;
    if (!db) {
      const realDbs = dbs.filter((d) => !d.cand.env.__cache && d.cand.kind === 'database');
      if (st.dbHint) db = realDbs.find((d) => d.cand.tech.startsWith(st.dbHint!)) ?? realDbs[0];
      else db = realDbs.length === 1 ? realDbs[0] : undefined;
    }
    if (!db && owner) db = ensureServiceDb(g, ctx, owner);
    if (!db) db = ensureSystemDb(g, ctx, st.dbHint);
    addTable(g, db.node.id, st.table);
  }
  (ctx as any).dbForService = dbForService;
}

function ensureServiceDb(g: GraphBuilder, ctx: AnalysisContext, s: ServiceCtx): InfraCtx {
  const id = `${s.cand.id}-db`;
  const existing = ctx.infra.find((i) => i.cand.id === id);
  if (existing) return existing;
  const tech = inferDbTech(s);
  const cand: InfraCandidate = { id, name: `${s.cand.name}-db`, tech: tech as any, kind: 'database', env: { __inferred: '1' }, dependsOn: [] };
  const node = g.addNode({ id: `db:${id}`, kind: 'database', name: cand.name, displayName: `${s.node.displayName} DB`, serviceKind: 'database', meta: { tech, inferred: true } });
  const ictx: InfraCtx = { cand, node, aliases: aliasesFor([cand.name]) };
  ctx.infra.push(ictx);
  return ictx;
}
function ensureSystemDb(g: GraphBuilder, ctx: AnalysisContext, hint?: string): InfraCtx {
  const id = 'database';
  const existing = ctx.infra.find((i) => i.cand.id === id);
  if (existing) return existing;
  const tech = hint === 'pg' ? 'postgres' : hint ?? 'unknown';
  const cand: InfraCandidate = { id, name: 'database', tech: tech as any, kind: 'database', env: { __inferred: '1' }, dependsOn: [] };
  const node = g.addNode({ id: `db:${id}`, kind: 'database', name: 'database', displayName: 'Database', serviceKind: 'database', meta: { tech, inferred: true } });
  const ictx: InfraCtx = { cand, node, aliases: aliasesFor(['database', 'db']) };
  ctx.infra.push(ictx);
  return ictx;
}
export function inferDbTech(s: ServiceCtx): string {
  if (s.dbTech) return s.dbTech;
  const deps = [...s.cand.npmDeps, ...s.cand.pyDeps, ...s.cand.goDeps, ...s.cand.javaDeps].join(' ').toLowerCase();
  if (/\bpg\b|postgres|psycopg|asyncpg|pgx|lib\/pq/.test(deps)) return 'postgres';
  if (/mysql|maria|pymysql/.test(deps)) return 'mysql';
  if (/mongo|mongoose|pymongo|motor/.test(deps)) return 'mongodb';
  if (/sqlite/.test(deps)) return 'sqlite';
  if (/redis|ioredis/.test(deps)) return 'redis';
  return 'unknown';
}

export function addTable(g: GraphBuilder, dbId: string, t: TableDef | { name: string; columns: TableDef['columns']; source?: TableDef['source'] }): GraphNode {
  const id = `tbl:${dbId.replace(/^db:/, '')}:${slug(t.name)}`;
  const node = g.addNode({ id, kind: 'table', name: t.name, displayName: humanize(t.name), source: t.source, meta: { columns: t.columns.length } });
  g.addEdge('HAS_TABLE', dbId, id);
  for (const c of t.columns) {
    const cid = `col:${id.replace(/^tbl:/, '')}:${slug(c.name)}`;
    g.addNode({ id: cid, kind: 'column', name: c.name, displayName: c.name, meta: { type: c.type, pk: c.pk, fk: c.fk } });
    g.addEdge('HAS_COLUMN', id, cid);
  }
  return node;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function assignDomains(g: GraphBuilder, ctx: AnalysisContext, config: VoyageConfig) {
  const domainOverrides: { re: RegExp; domain: string }[] = [];
  for (const [domain, globs] of Object.entries(config.domains ?? {})) for (const gl of globs) domainOverrides.push({ re: globToRegex(gl), domain });

  const ensureDomain = (name: string) => {
    const id = `domain:${slug(name)}`;
    if (!g.getNode(id)) {
      g.addNode({ id, kind: 'domain', name, displayName: name });
      g.contains('system', id);
    }
    return id;
  };

  for (const s of ctx.services) {
    const svcConf = config.services?.[s.cand.name] ?? config.services?.[s.cand.id];
    let domain = svcConf?.domain;
    if (!domain) domain = domainOverrides.find((o) => o.re.test(s.cand.name) || o.re.test(s.cand.id) || o.re.test(s.cand.dir))?.domain;
    if (!domain) {
      const hints = [
        ...s.endpoints.map((e) => e.path),
        ...g.children(s.node.id, 'module').map((m) => m.name),
        s.cand.dir,
        s.node.description ?? '',
      ];
      const c = classifyDomain(s.cand.name, hints);
      domain = c.domain;
      s.node.meta.domainConfidence = c.confidence;
      if (s.node.serviceKind === 'frontend' && domain === 'General') domain = 'Frontend';
      if (s.node.serviceKind === 'gateway') domain = 'Infrastructure';
      if (s.node.serviceKind === 'library' && domain === 'General') domain = 'Infrastructure';
    }
    s.node.domain = domain;
    g.contains(ensureDomain(domain), s.node.id);
  }
  // infra: databases go to the domain of their (single) owner service; brokers/caches -> Infrastructure
  for (const i of ctx.infra) {
    let domain = 'Infrastructure';
    if (i.node.kind === 'database') {
      const users = g.edgesTo(i.node.id, 'DEPENDS_ON').map((e) => g.getNode(e.from)).filter((n): n is GraphNode => !!n && n.kind === 'service');
      const domains = new Set(users.map((u) => u.domain).filter(Boolean));
      if (domains.size === 1) domain = [...domains][0]!;
      else {
        const c = classifyDomain(i.cand.name);
        if (c.confidence >= 0.7 && c.domain !== 'General') domain = c.domain;
      }
    }
    if (i.node.kind === 'service') {
      // gateway containers
      domain = 'Infrastructure';
    }
    const override = domainOverrides.find((o) => o.re.test(i.cand.name))?.domain;
    i.node.domain = override ?? domain;
    g.contains(ensureDomain(i.node.domain), i.node.id);
  }
  // externals live outside the world but still get a pseudo-domain for navigation
  const externals = g.nodesOfKind('external');
  if (externals.length) {
    const id = ensureDomain('Outside World');
    for (const e of externals) {
      e.domain = 'Outside World';
      g.contains(id, e.id);
    }
  }
  // If everything landed in one "General" domain for a single-service repo, split by top-level modules for a nicer world
  const domains = g.nodesOfKind('domain');
  for (const d of domains) d.meta.services = g.children(d.id).length;
}

/**
 * A gateway route (`/api/customer/** → customers-service`, StripPrefix=2) exposes every door of the downstream
 * service at the gateway: synthesize those doors (`GET /api/customer/owners/{ownerId}` on the gateway) and remember
 * which downstream door they forward to, so a Voyage can start at the entrance and continue into the service.
 */
function expandGatewayRoutes(g: GraphBuilder, ctx: AnalysisContext) {
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const gw of ctx.services) {
    if (!gw.gatewayRoutes?.length) continue;
    for (const route of gw.gatewayRoutes) {
      const target = ctx.services.find((s) => s !== gw && s.aliases.has(norm(route.target)));
      if (!target) continue;
      let count = 0;
      for (const ep of [...target.endpoints]) {
        if ((ep as any).proxyTo) continue; // never chain gateway-of-gateway doors
        const p = gatewayPathFor(route, ep.path);
        if (!p) continue;
        const method = ep.method;
        const epId = `ep:${gw.cand.id}:${slug(`${method} ${p}`)}`;
        if (g.getNode(epId)) continue; // a real handler on the gateway wins (e.g. an aggregating controller)
        const epNode = g.addNode({
          id: epId,
          kind: 'endpoint',
          name: `${method} ${p}`,
          displayName: `${method} ${p}`,
          source: { file: route.file, line: route.line },
          description: `route ${route.id}: ${route.prefix}/** → ${route.target}${route.strip ? ` (StripPrefix=${route.strip})` : ''}`,
          meta: { method, path: p, protocol: ep.protocol ?? 'REST', proxyTo: ep.nodeId, proxyService: target.node.id, route: route.id, routePrefix: route.prefix, strip: route.strip, evidence: 'config', input: ep.input, output: ep.output },
        });
        g.addEdge('HAS_ENDPOINT', gw.node.id, epId);
        gw.endpoints.push({ method, path: p, line: route.line, nodeId: epId, file: route.file, input: ep.input, output: ep.output, protocol: ep.protocol, proxyTo: ep.nodeId } as any);
        void epNode;
        count++;
      }
      if (count) g.warnings.push(`gateway ${gw.cand.name}: route ${route.id} exposes ${count} door(s) of ${target.cand.name} under ${route.prefix}`);
    }
  }
}
