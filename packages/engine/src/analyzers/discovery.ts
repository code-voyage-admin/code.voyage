import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { exists, readJson, readText, toPosix, IGNORED_DIRS } from './fs.js';

export type InfraTech =
  | 'postgres'
  | 'mysql'
  | 'mongodb'
  | 'redis'
  | 'sqlite'
  | 'elasticsearch'
  | 'kafka'
  | 'rabbitmq'
  | 'nats'
  | 'sqs'
  | 'zookeeper'
  | 'nginx'
  | 'unknown';

export interface ServiceCandidate {
  id: string; // slug
  name: string; // directory / compose name
  dir: string; // repo-relative posix dir ('' = root)
  manifests: string[]; // package.json, go.mod ...
  languages: string[]; // ts, py, go ...
  compose?: {
    serviceName: string;
    image?: string;
    env: Record<string, string>;
    dependsOn: string[];
    ports: string[];
  };
  npmDeps: string[];
  pyDeps: string[];
  goDeps: string[];
  javaDeps: string[];
  packageName?: string;
  description?: string;
}

export interface InfraCandidate {
  id: string;
  name: string; // compose service name
  tech: InfraTech;
  kind: 'database' | 'broker' | 'gateway' | 'cache';
  image?: string;
  env: Record<string, string>;
  dependsOn: string[];
}

export interface Discovery {
  services: ServiceCandidate[];
  infra: InfraCandidate[];
  composeFile?: string;
  notes: string[];
}

const MANIFESTS = ['package.json', 'go.mod', 'pyproject.toml', 'requirements.txt', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'Cargo.toml', 'composer.json', 'Gemfile', '*.csproj', 'setup.py', 'Pipfile'];
const SERVICE_PARENTS = ['services', 'apps', 'packages', 'backend', 'microservices', 'cmd', 'src/services', 'modules', 'projects', 'libs'];

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'root';
}

export function techFromImage(image: string): InfraTech {
  const i = image.toLowerCase();
  if (/postgres|pgvector|timescale/.test(i)) return 'postgres';
  if (/mysql|mariadb/.test(i)) return 'mysql';
  if (/mongo/.test(i)) return 'mongodb';
  if (/redis|valkey/.test(i)) return 'redis';
  if (/elasticsearch|opensearch/.test(i)) return 'elasticsearch';
  if (/kafka|redpanda/.test(i)) return 'kafka';
  if (/rabbitmq/.test(i)) return 'rabbitmq';
  if (/nats/.test(i)) return 'nats';
  if (/localstack|elasticmq/.test(i)) return 'sqs';
  if (/zookeeper/.test(i)) return 'zookeeper';
  if (/nginx|traefik|kong|envoy|haproxy/.test(i)) return 'nginx';
  return 'unknown';
}

export function infraKind(t: InfraTech): InfraCandidate['kind'] | undefined {
  switch (t) {
    case 'postgres':
    case 'mysql':
    case 'mongodb':
    case 'sqlite':
    case 'elasticsearch':
      return 'database';
    case 'redis':
      return 'cache';
    case 'kafka':
    case 'rabbitmq':
    case 'nats':
    case 'sqs':
      return 'broker';
    case 'nginx':
      return 'gateway';
    default:
      return undefined;
  }
}

/** Match a compose service (name/image) to a source directory in the repo. */
function findSourceDirFor(root: string, name: string, image: string): string | undefined {
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  const wanted = new Set([norm(name), norm(image.split('/').pop()!.split(':')[0])]);
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !IGNORED_DIRS.has(e.name)).map((e) => e.name);
  const nested = dirs.flatMap((d) => (SERVICE_PARENTS.includes(d) ? (fs.readdirSync(path.join(root, d), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `${d}/${e.name}`)) : []));
  const all = [...dirs, ...nested];
  const exact = all.find((d) => wanted.has(norm(path.basename(d))));
  if (exact) return exact;
  const suffix = all.find((d) => [...wanted].some((w) => w.length >= 5 && (norm(path.basename(d)).endsWith(w) || w.endsWith(norm(path.basename(d))))));
  if (suffix && hasManifest(path.join(root, suffix)).length) return suffix;
  return undefined;
}

/** Modules declared by a root build file: Maven <modules>, Gradle settings include(...), pnpm-workspace, lerna. */
function listBuildModules(root: string): string[] {
  const out: string[] = [];
  const pom = readText(path.join(root, 'pom.xml'));
  if (pom) for (const m of pom.matchAll(/<module>\s*([^<\s]+)\s*<\/module>/g)) out.push(toPosix(path.normalize(m[1])));
  const settings = readText(path.join(root, 'settings.gradle')) || readText(path.join(root, 'settings.gradle.kts'));
  if (settings) for (const m of settings.matchAll(/include\s*\(?\s*['"]:?([^'"]+)['"]/g)) out.push(m[1].replace(/:/g, '/'));
  return out.filter((m) => m && m !== '.' && !m.startsWith('..'));
}

function hasManifest(dirAbs: string): string[] {
  const found: string[] = [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dirAbs);
  } catch {
    return found;
  }
  for (const m of MANIFESTS) {
    if (m.startsWith('*')) {
      const ext = m.slice(1);
      if (entries.some((e) => e.endsWith(ext))) found.push(m);
    } else if (entries.includes(m)) found.push(m);
  }
  return found;
}

function detectLanguages(dirAbs: string): string[] {
  const langs = new Set<string>();
  const stack = [dirAbs];
  let scanned = 0;
  while (stack.length && scanned < 400) {
    const d = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('.')) stack.push(path.join(d, e.name));
      } else {
        scanned++;
        const ext = path.extname(e.name);
        if (['.ts', '.tsx'].includes(ext)) langs.add('ts');
        else if (['.js', '.jsx', '.mjs', '.cjs'].includes(ext)) langs.add('js');
        else if (ext === '.py') langs.add('py');
        else if (ext === '.go') langs.add('go');
        else if (['.java', '.kt'].includes(ext)) langs.add('java');
        else if (ext === '.rb') langs.add('rb');
        else if (ext === '.php') langs.add('php');
        else if (ext === '.cs') langs.add('cs');
        else if (ext === '.rs') langs.add('rs');
      }
    }
  }
  return [...langs];
}

function readDeps(dirAbs: string): Pick<ServiceCandidate, 'npmDeps' | 'pyDeps' | 'goDeps' | 'javaDeps' | 'packageName' | 'description'> {
  const out = { npmDeps: [] as string[], pyDeps: [] as string[], goDeps: [] as string[], javaDeps: [] as string[], packageName: undefined as string | undefined, description: undefined as string | undefined };
  const pkg = readJson<any>(path.join(dirAbs, 'package.json'));
  if (pkg) {
    out.npmDeps = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}), ...(pkg.peerDependencies ?? {}) });
    out.packageName = pkg.name;
    out.description = pkg.description;
  }
  const req = readText(path.join(dirAbs, 'requirements.txt'));
  if (req) out.pyDeps.push(...req.split(/\r?\n/).map((l) => l.trim().split(/[=<>~\[ ;#]/)[0].toLowerCase()).filter(Boolean));
  const pyproject = readText(path.join(dirAbs, 'pyproject.toml'));
  if (pyproject) {
    const m = pyproject.match(/dependencies\s*=\s*\[([\s\S]*?)\]/);
    if (m) out.pyDeps.push(...[...m[1].matchAll(/"([^"\s=<>~\[]+)/g)].map((x) => x[1].toLowerCase()));
    const dm = pyproject.match(/\[tool\.poetry\.dependencies\]([\s\S]*?)(\n\[|$)/);
    if (dm) out.pyDeps.push(...dm[1].split(/\n/).map((l) => l.trim().split(/\s*=/)[0].toLowerCase()).filter((x) => x && x !== 'python'));
    const nm = pyproject.match(/name\s*=\s*"([^"]+)"/);
    if (nm && !out.packageName) out.packageName = nm[1];
    const desc = pyproject.match(/description\s*=\s*"([^"]+)"/);
    if (desc) out.description = desc[1];
  }
  const gomod = readText(path.join(dirAbs, 'go.mod'));
  if (gomod) {
    out.goDeps = [...gomod.matchAll(/^\s*([a-zA-Z0-9.\-_/]+)\s+v[0-9]/gm)].map((x) => x[1]);
    const mod = gomod.match(/^module\s+(\S+)/m);
    if (mod) out.packageName = mod[1].split('/').pop();
  }
  const pom = readText(path.join(dirAbs, 'pom.xml'));
  if (pom) out.javaDeps = [...pom.matchAll(/<artifactId>([^<]+)<\/artifactId>/g)].map((x) => x[1]);
  const gradle = readText(path.join(dirAbs, 'build.gradle')) || readText(path.join(dirAbs, 'build.gradle.kts'));
  if (gradle) out.javaDeps.push(...[...gradle.matchAll(/['"]([a-zA-Z0-9.\-_]+:[a-zA-Z0-9.\-_]+)(?::[^'"]+)?['"]/g)].map((x) => x[1]));
  return out;
}

function parseCompose(root: string): { file?: string; services: Record<string, any> } {
  for (const f of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'docker-compose.dev.yml', 'deploy/docker-compose.yml']) {
    const p = path.join(root, f);
    if (exists(p)) {
      try {
        const doc = YAML.parse(readText(p));
        if (doc && typeof doc === 'object' && doc.services) return { file: f, services: doc.services };
      } catch {
        /* ignore */
      }
    }
  }
  return { services: {} };
}

function envToRecord(env: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!env) return out;
  if (Array.isArray(env)) {
    for (const item of env) {
      const s = String(item);
      const i = s.indexOf('=');
      if (i > 0) out[s.slice(0, i)] = s.slice(i + 1);
      else out[s] = '';
    }
  } else if (typeof env === 'object') {
    for (const [k, v] of Object.entries(env)) out[k] = v == null ? '' : String(v);
  }
  return out;
}

export function discoverServices(root: string, extraIgnore: string[] = []): Discovery {
  const notes: string[] = [];
  const services = new Map<string, ServiceCandidate>(); // key = dir
  const infra: InfraCandidate[] = [];
  const ignore = new Set([...IGNORED_DIRS, ...extraIgnore]);

  const compose = parseCompose(root);
  const composeByDir = new Map<string, string>();
  for (const [name, def] of Object.entries<any>(compose.services)) {
    if (!def || typeof def !== 'object') continue;
    const image: string | undefined = def.image;
    const build = def.build;
    const dependsOn: string[] = Array.isArray(def.depends_on) ? def.depends_on : def.depends_on ? Object.keys(def.depends_on) : [];
    const env = envToRecord(def.environment);
    const ports = Array.isArray(def.ports) ? def.ports.map(String) : [];
    if (build) {
      let ctx = typeof build === 'string' ? build : build.context ?? '.';
      ctx = toPosix(path.normalize(ctx)).replace(/^\.\/?/, '').replace(/\/$/, '');
      const dirAbs = path.join(root, ctx);
      const cand: ServiceCandidate = {
        id: slugify(name),
        name,
        dir: ctx,
        manifests: exists(dirAbs) ? hasManifest(dirAbs) : [],
        languages: exists(dirAbs) ? detectLanguages(dirAbs) : [],
        compose: { serviceName: name, image, env, dependsOn, ports },
        ...readDeps(dirAbs),
      };
      services.set(ctx, cand);
      composeByDir.set(ctx, name);
    } else if (image) {
      const tech = techFromImage(image);
      const kind = infraKind(tech);
      if (kind) {
        infra.push({ id: slugify(name), name, tech, kind, image, env, dependsOn });
      } else if (tech === 'zookeeper') {
        // support process, not a building
      } else if (/prometheus|grafana|zipkin|jaeger|kibana|loki|tempo|otel|opentelemetry|collector|cadvisor|node-exporter/.test(image.toLowerCase()) || /prometheus|grafana|zipkin|jaeger|tracing|kibana|loki|tempo/.test(name.toLowerCase())) {
        notes.push(`compose service "${name}" (${image}) is observability tooling — reserved for Live Voyage, not shown`);
      } else {
        // a prebuilt image: does it correspond to a source directory in this repo? (e.g. image foo/customers-service ↔ spring-petclinic-customers-service/)
        const dir = findSourceDirFor(root, name, image);
        if (dir) {
          const dirAbs = path.join(root, dir);
          services.set(dir, { id: slugify(name), name, dir, manifests: hasManifest(dirAbs), languages: detectLanguages(dirAbs), compose: { serviceName: name, image, env, dependsOn, ports }, ...readDeps(dirAbs) });
          composeByDir.set(dir, name);
        } else {
          // an unknown prebuilt image: treat as an external-ish service container
          infra.push({ id: slugify(name), name, tech: 'unknown', kind: 'gateway', image, env, dependsOn });
          notes.push(`compose service "${name}" uses image ${image} (unclassified) — shown as gateway/other`);
        }
      }
    }
  }
  if (compose.file) notes.push(`compose: ${compose.file} (${Object.keys(compose.services).length} services)`);

  // Maven / Gradle multi-module builds, pnpm/lerna workspaces: every top-level module with its own manifest is a service
  const rootModules = listBuildModules(root);
  for (const rel of rootModules) {
    if (services.has(rel) || [...services.keys()].some((k) => k && rel.startsWith(k + '/'))) continue;
    const dirAbs = path.join(root, rel);
    if (!exists(dirAbs)) continue;
    const manifests = hasManifest(dirAbs);
    const langs = detectLanguages(dirAbs);
    if (manifests.length === 0 && langs.length === 0) continue;
    const name = path.basename(rel);
    services.set(rel, { id: slugify(name), name, dir: rel, manifests, languages: langs, ...readDeps(dirAbs) });
  }

  // Monorepo folder conventions
  for (const parent of SERVICE_PARENTS) {
    const pAbs = path.join(root, parent);
    if (!exists(pAbs)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(pAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || ignore.has(e.name) || e.name.startsWith('.')) continue;
      const rel = toPosix(path.join(parent, e.name));
      if (services.has(rel)) continue;
      const dirAbs = path.join(root, rel);
      const manifests = hasManifest(dirAbs);
      const langs = detectLanguages(dirAbs);
      if (manifests.length === 0 && langs.length === 0) continue;
      services.set(rel, {
        id: slugify(e.name),
        name: e.name,
        dir: rel,
        manifests,
        languages: langs,
        ...readDeps(dirAbs),
      });
    }
  }

  // Root as a service if nothing else found. For a monolith, promote top-level source modules to buildings
  // so the world has a district structure (World -> modules as buildings -> sub-dirs as floors).
  if (services.size === 0) {
    const manifests = hasManifest(root);
    const rootDeps = readDeps(root);
    const srcRoot = ['src', 'app', 'lib', 'internal', 'pkg', 'server', 'source'].find((d) => exists(path.join(root, d)) && fs.statSync(path.join(root, d)).isDirectory());
    const scanDir = srcRoot ? path.join(root, srcRoot) : root;
    let subdirs: string[] = [];
    try {
      subdirs = fs
        .readdirSync(scanDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !ignore.has(e.name) && !e.name.startsWith('.') && !/^(test|tests|__tests__|spec|specs|e2e|scripts?|tools?|docs?|assets|public|static|types?|typings|migrations|config|configs|bin|dist|build|examples?|benchmarks?)$/i.test(e.name))
        .map((e) => e.name)
        .filter((n) => detectLanguages(path.join(scanDir, n)).length > 0);
    } catch {
      /* ignore */
    }
    if (subdirs.length >= 3 && subdirs.length <= 60) {
      for (const n of subdirs) {
        const rel = toPosix(path.join(srcRoot ?? '', n));
        services.set(rel, { id: slugify(n), name: n, dir: rel, manifests: [], languages: detectLanguages(path.join(root, rel)), ...rootDeps, packageName: undefined, description: undefined });
      }
      // files directly under the source root become the "core" building
      const rootName = path.basename(root);
      services.set(srcRoot ?? '', { id: slugify(`${rootName}-core`), name: `${rootName}-core`, dir: srcRoot ?? '', manifests, languages: detectLanguages(root), ...rootDeps, packageName: undefined, description: rootDeps.description ?? `Entry point and shared code of ${rootName}` });
      notes.push(`monolith: split ${subdirs.length} top-level modules of ${srcRoot ?? '.'} into buildings`);
    } else {
      services.set('', {
        id: slugify(path.basename(root)),
        name: path.basename(root),
        dir: '',
        manifests,
        languages: detectLanguages(root),
        ...rootDeps,
      });
      notes.push('single-service repository (root)');
    }
  }

  // Observability tooling (grafana/prometheus/zipkin… containers built from a Dockerfile only) is Live Voyage material — not buildings
  for (const [dir, svc] of [...services]) {
    if (/prometheus|grafana|zipkin|jaeger|tracing|kibana|loki|tempo|otel/.test(svc.name.toLowerCase()) && svc.languages.length === 0) {
      services.delete(dir);
      notes.push(`compose service "${svc.name}" is observability tooling — reserved for Live Voyage, not shown`);
    }
  }

  // Ensure ids unique
  const seen = new Map<string, number>();
  for (const s of services.values()) {
    const n = seen.get(s.id) ?? 0;
    seen.set(s.id, n + 1);
    if (n > 0) s.id = `${s.id}-${n + 1}`;
  }

  return { services: [...services.values()], infra, composeFile: compose.file, notes };
}
