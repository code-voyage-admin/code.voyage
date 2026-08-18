/**
 * Turns per-service facts (http calls, env vars, messaging, tables, imports, compose)
 * into DEPENDS_ON / PRODUCES / CONSUMES / READS_WRITES edges. Every edge carries the
 * evidence it was derived from so the Connection Inspector can explain itself.
 */
import type { GraphBuilder } from '../graph/builder.js';
import { humanize, slug } from '../graph/builder.js';
import type { GraphNode, Protocol } from '../graph/types.js';
import type { AnalysisContext, InfraCtx, ServiceCtx } from './context.js';
import type { InfraCandidate } from './discovery.js';
import { addTable, inferDbTech } from './analyze.js';

const KNOWN_SDKS: { re: RegExp; name: string; host: string }[] = [
  { re: /^stripe$/, name: 'Stripe', host: 'api.stripe.com' },
  { re: /^twilio$/, name: 'Twilio', host: 'api.twilio.com' },
  { re: /^@sendgrid\/mail$|^sendgrid$/, name: 'SendGrid', host: 'api.sendgrid.com' },
  { re: /^plaid$/, name: 'Plaid', host: 'api.plaid.com' },
  { re: /^openai$/, name: 'OpenAI', host: 'api.openai.com' },
  { re: /^@anthropic-ai\/sdk$|^anthropic$/, name: 'Anthropic', host: 'api.anthropic.com' },
  { re: /^@aws-sdk\/client-s3$|^boto3$|^aws-sdk$/, name: 'AWS', host: 'amazonaws.com' },
  { re: /^@aws-sdk\/client-ses$/, name: 'AWS SES', host: 'ses.amazonaws.com' },
  { re: /^@google-cloud\//, name: 'Google Cloud', host: 'googleapis.com' },
  { re: /^firebase-admin$|^firebase$/, name: 'Firebase', host: 'firebase.googleapis.com' },
  { re: /^@slack\/web-api$|^slack-sdk$/, name: 'Slack', host: 'slack.com' },
  { re: /^@sentry\//, name: 'Sentry', host: 'sentry.io' },
  { re: /^mailgun/, name: 'Mailgun', host: 'api.mailgun.net' },
  { re: /^adyen|^@adyen\//, name: 'Adyen', host: 'checkout-test.adyen.com' },
  { re: /^braintree$/, name: 'Braintree', host: 'api.braintreegateway.com' },
  { re: /^paypal|^@paypal\//, name: 'PayPal', host: 'api.paypal.com' },
];

const EXTERNAL_NAME_HINTS: Record<string, string> = {
  'api.stripe.com': 'Stripe',
  'api.twilio.com': 'Twilio',
  'api.sendgrid.com': 'SendGrid',
  'api.openai.com': 'OpenAI',
  'api.anthropic.com': 'Anthropic',
  'api.github.com': 'GitHub',
  'graph.facebook.com': 'Facebook',
  'api.plaid.com': 'Plaid',
  'hooks.slack.com': 'Slack',
  'api.exchangerate.host': 'ExchangeRate',
};

export function resolveConnections(g: GraphBuilder, ctx: AnalysisContext) {
  const dbForService = (ctx as any).dbForService as (s: ServiceCtx) => InfraCtx | undefined;
  const aliasIndex = new Map<string, ServiceCtx>();
  for (const s of ctx.services) for (const a of s.aliases) if (!aliasIndex.has(a)) aliasIndex.set(a, s);
  const infraAlias = new Map<string, InfraCtx>();
  for (const i of ctx.infra) for (const a of i.aliases) infraAlias.set(a, i);
  const portIndex = new Map<string, ServiceCtx>();
  for (const s of ctx.services) for (const p of s.ports) portIndex.set(p, s);
  // endpoint first-segment index for path-based routing (gateways)
  const segIndex = new Map<string, ServiceCtx[]>();
  for (const s of ctx.services) {
    for (const ep of s.endpoints) {
      const seg = ep.path.split('/').filter(Boolean)[0];
      if (!seg || seg.startsWith(':') || seg.startsWith('{')) continue;
      const key = seg.toLowerCase().replace(/s$/, '');
      const arr = segIndex.get(key) ?? [];
      if (!arr.includes(s)) arr.push(s);
      segIndex.set(key, arr);
    }
  }

  const findServiceByAlias = (raw: string, exclude?: ServiceCtx): ServiceCtx | undefined => {
    const norm = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!norm) return undefined;
    const direct = aliasIndex.get(norm);
    if (direct && direct !== exclude) return direct;
    // env var style: RISK_SERVICE_URL -> risk
    const tokens = raw.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && !/^(url|uri|host|hostname|base|api|service|svc|endpoint|addr|address|port|http|https|internal|external|public|private|server|client|grpc|ws|v\d+|env|config|default|local|dev|prod)$/.test(t));
    const joined = tokens.join('');
    if (joined) {
      const hit = aliasIndex.get(joined);
      if (hit && hit !== exclude) return hit;
    }
    // longest alias contained in raw
    let best: ServiceCtx | undefined;
    let bestLen = 0;
    for (const [a, s] of aliasIndex) {
      if (a.length >= 4 && norm.includes(a) && a.length > bestLen && s !== exclude) {
        best = s;
        bestLen = a.length;
      }
    }
    return best;
  };
  const findInfraByAlias = (raw: string): InfraCtx | undefined => {
    const norm = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (infraAlias.has(norm)) return infraAlias.get(norm);
    for (const [a, i] of infraAlias) if (a.length >= 4 && norm.includes(a)) return i;
    return undefined;
  };

  const ensureExternal = (host: string, hint?: string): GraphNode => {
    const h = host.toLowerCase();
    const cfgName = ctx.config.externals?.[h] ?? Object.entries(ctx.config.externals ?? {}).find(([k]) => h.endsWith(k))?.[1];
    const id = `ext:${slug(h)}`;
    const name = cfgName ?? hint ?? EXTERNAL_NAME_HINTS[h] ?? guessExternalName(h);
    return g.addNode({ id, kind: 'external', name: h, displayName: name, serviceKind: 'external', meta: { host: h } });
  };
  const ensureBroker = (system: string): InfraCtx => {
    const tech = system === 'kafka' ? 'kafka' : system === 'rabbitmq' ? 'rabbitmq' : system === 'nats' ? 'nats' : 'sqs';
    let b = ctx.infra.find((i) => i.node.kind === 'broker' && i.cand.tech === tech);
    if (b) return b;
    const cand: InfraCandidate = { id: tech, name: tech, tech, kind: 'broker', env: { __inferred: '1' }, dependsOn: [] };
    const node = g.addNode({ id: `broker:${tech}`, kind: 'broker', name: tech, displayName: humanize(tech === 'sqs' ? 'SQS' : tech), serviceKind: 'broker', meta: { tech, inferred: true } });
    b = { cand, node, aliases: new Set([tech]) };
    ctx.infra.push(b);
    return b;
  };

  // ------------------------------------------------------------ HTTP calls
  for (const s of ctx.services) {
    for (const call of s.httpCalls) {
      const parsed = parseUrl(call.url);
      let target: GraphNode | undefined;
      let evidence = call.evidence ?? 'ast';
      let confidence = call.evidence === 'config' ? 0.75 : 0.9;
      let protocol: Protocol = 'REST';
      if (parsed.scheme === 'ws' || parsed.scheme === 'wss') protocol = 'WEBSOCKET';
      if (parsed.scheme === 'grpc' || (s.capabilities.has('grpc') && parsed.path === '' && !parsed.scheme)) protocol = 'GRPC';

      if (parsed.host) {
        const h = parsed.host.toLowerCase();
        if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === 'host.docker.internal') {
          const t = parsed.port ? portIndex.get(parsed.port) : undefined;
          if (t && t !== s) target = t.node;
          else confidence = 0.4;
        } else if (h.includes('.') && !h.endsWith('.local') && !h.endsWith('.internal') && !h.endsWith('.svc') && !h.includes('.svc.cluster')) {
          const svc = findServiceByAlias(h.split('.')[0], s);
          if (svc && /\.(local|internal|svc|cluster|localdomain)/.test(h)) target = svc.node;
          else {
            target = ensureExternal(h);
            protocol = protocol === 'REST' ? 'EXTERNAL' : protocol;
          }
        } else {
          const svc = findServiceByAlias(h.replace(/\.(local|internal|svc.*)$/, ''), s);
          if (svc) target = svc.node;
          else {
            const inf = findInfraByAlias(h);
            if (inf) target = inf.node;
          }
        }
      }
      if (!target && parsed.placeholder) {
        const svc = findServiceByAlias(parsed.placeholder, s);
        if (svc) {
          target = svc.node;
          evidence = 'env';
          confidence = 0.7;
        } else {
          // maybe an env var whose value in compose/.env points somewhere
          const val = s.cand.compose?.env?.[parsed.placeholder];
          if (val) {
            const p2 = parseUrl(val);
            const svc2 = p2.host ? findServiceByAlias(p2.host, s) : undefined;
            if (svc2) {
              target = svc2.node;
              evidence = 'compose-env';
              confidence = 0.8;
            } else if (p2.host && p2.host.includes('.')) {
              target = ensureExternal(p2.host);
              protocol = 'EXTERNAL';
            }
          }
        }
      }
      if (!target && parsed.path) {
        // path-based routing: /api/payments/... -> service with endpoints under /payments
        const segs = parsed.path.split('/').filter(Boolean).filter((x) => !/^(api|v\d+|internal|public)$/i.test(x));
        const key = segs[0]?.toLowerCase().replace(/s$/, '');
        const cands = key ? (segIndex.get(key) ?? []).filter((c) => c !== s) : [];
        if (cands.length === 1) {
          target = cands[0].node;
          evidence = 'path';
          confidence = 0.5;
        } else if (key) {
          const svc = findServiceByAlias(key, s);
          if (svc) {
            target = svc.node;
            evidence = 'path';
            confidence = 0.4;
          }
        }
      }
      if (!target || target.id === s.node.id) continue;
      // match a concrete endpoint on the target
      const targetCtx = ctx.services.find((x) => x.node.id === target!.id);
      let endpointId: string | undefined;
      let endpointPath = parsed.path || undefined;
      let input: string | undefined;
      let output: string | undefined;
      if (targetCtx && parsed.path) {
        const ep = matchEndpoint(targetCtx, call.method, parsed.path);
        if (ep) {
          endpointId = ep.nodeId;
          endpointPath = ep.path;
          input = ep.input;
          output = ep.output;
        }
      }
      if (targetCtx?.node.serviceKind === 'gateway' || s.node.serviceKind === 'gateway') protocol = protocol === 'REST' ? 'REST' : protocol;
      g.addEdge('DEPENDS_ON', s.node.id, target.id, {
        protocol,
        meta: {
          method: call.method,
          endpoint: endpointPath,
          endpointId,
          input,
          output,
          url: call.url,
          source: { file: call.file, line: call.line },
          caller: call.fn,
          proxyPrefix: (call as any).proxyPrefix,
          evidence,
          confidence,
        },
      });
    }
    // ------------------------------------------------------------ SDK-based externals
    const deps = [...s.cand.npmDeps, ...s.cand.pyDeps, ...s.cand.goDeps, ...s.cand.javaDeps];
    for (const d of deps) {
      const sdk = KNOWN_SDKS.find((k) => k.re.test(d.toLowerCase()));
      if (!sdk) continue;
      const ext = ensureExternal(sdk.host, sdk.name);
      g.addEdge('DEPENDS_ON', s.node.id, ext.id, { protocol: 'EXTERNAL', meta: { evidence: 'sdk', sdk: d, confidence: 0.7 } });
    }
    // ------------------------------------------------------------ env-var based service links (no literal http call captured)
    for (const key of s.envKeys) {
      if (!/(URL|URI|HOST|ADDR|ADDRESS|ENDPOINT|BASE|SERVICE|GRPC|TARGET)/i.test(key)) continue;
      if (/(DATABASE|DB_|POSTGRES|PG|MYSQL|MONGO|REDIS|KAFKA|RABBIT|AMQP|BROKER|NATS|SQS|SMTP|S3|BUCKET|JWT|CORS|PUBLIC|FRONTEND|WEB_|APP_URL|CLIENT_URL|ORIGIN)/i.test(key)) continue;
      const svc = findServiceByAlias(key, s);
      if (svc && svc !== s) {
        const already = g.edgesFrom(s.node.id, 'DEPENDS_ON').some((e) => e.to === svc.node.id);
        if (already) continue;
        const protocol: Protocol = /GRPC|_ADDR$/i.test(key) ? 'GRPC' : /WS_|SOCKET/i.test(key) ? 'WEBSOCKET' : 'HTTP';
        g.addEdge('DEPENDS_ON', s.node.id, svc.node.id, { protocol, meta: { evidence: 'env', envKey: key, confidence: 0.5 } });
      }
    }
    // compose env values pointing to other services (http://x:port)
    for (const [k, v] of Object.entries(s.cand.compose?.env ?? {})) {
      const p = parseUrl(v);
      if (!p.host || /^(localhost|127\.0\.0\.1)$/.test(p.host)) continue;
      const svc = findServiceByAlias(p.host, s);
      if (svc && svc !== s) {
        const already = g.edgesFrom(s.node.id, 'DEPENDS_ON').some((e) => e.to === svc.node.id);
        if (!already) g.addEdge('DEPENDS_ON', s.node.id, svc.node.id, { protocol: /grpc/i.test(k + v) ? 'GRPC' : 'HTTP', meta: { evidence: 'compose-env', envKey: k, confidence: 0.6 } });
      }
    }
    // ------------------------------------------------------------ workspace imports (monorepo libraries)
    for (const ff of s.files) {
      for (const imp of ff.imports) {
        if (imp.spec.startsWith('.') || imp.spec.startsWith('/')) {
          // relative import that escapes the service dir -> shared code
          if (imp.spec.startsWith('..')) {
            const abs = normalizeJoin(ff.file, imp.spec);
            const other = ctx.services.find((o) => o !== s && o.cand.dir && (abs === o.cand.dir || abs.startsWith(o.cand.dir + '/')));
            if (other) g.addEdge('DEPENDS_ON', s.node.id, other.node.id, { protocol: 'INTERNAL', meta: { evidence: 'import', source: { file: ff.file, line: imp.line }, confidence: 0.9 } });
          }
          continue;
        }
        const other = ctx.services.find((o) => o !== s && o.cand.packageName && (imp.spec === o.cand.packageName || imp.spec.startsWith(o.cand.packageName + '/')));
        if (other) g.addEdge('DEPENDS_ON', s.node.id, other.node.id, { protocol: 'INTERNAL', meta: { evidence: 'import', source: { file: ff.file, line: imp.line }, confidence: 0.9 } });
      }
    }
    // ------------------------------------------------------------ messaging
    for (const m of s.messaging) {
      const broker = ensureBroker(m.system);
      const topicId = `topic:${broker.cand.id}:${slug(m.topic)}`;
      const topic = g.addNode({ id: topicId, kind: 'topic', name: m.topic, displayName: m.topic, meta: { system: m.system, producers: [], consumers: [] } });
      g.addEdge('HAS_TOPIC', broker.node.id, topicId);
      const proto: Protocol = m.system === 'kafka' ? 'KAFKA' : m.system === 'rabbitmq' ? 'RABBITMQ' : m.system === 'nats' ? 'KAFKA' : 'RABBITMQ';
      if (m.op === 'produce') {
        g.addEdge('PRODUCES', s.node.id, topicId, { protocol: proto, meta: { topic: m.topic, source: { file: m.file, line: m.line }, caller: m.fn, evidence: 'ast', confidence: 0.9 } });
        pushUnique(topic.meta.producers as string[], s.node.id);
        g.addEdge('DEPENDS_ON', s.node.id, broker.node.id, { protocol: proto, meta: { role: 'producer', topic: m.topic, source: { file: m.file, line: m.line }, evidence: 'ast', confidence: 0.9 } });
      } else {
        g.addEdge('CONSUMES', topicId, s.node.id, { protocol: proto, meta: { topic: m.topic, source: { file: m.file, line: m.line }, caller: m.fn, evidence: 'ast', confidence: 0.9 } });
        pushUnique(topic.meta.consumers as string[], s.node.id);
        g.addEdge('DEPENDS_ON', s.node.id, broker.node.id, { protocol: proto, meta: { role: 'consumer', topic: m.topic, source: { file: m.file, line: m.line }, evidence: 'ast', confidence: 0.9 } });
      }
    }
    // capability without concrete topic (e.g. kafkajs imported, topic in variable)
    for (const cap of ['kafka', 'rabbitmq', 'nats', 'sqs'] as const) {
      if (s.capabilities.has(cap) && !s.messaging.some((m) => m.system === cap)) {
        const broker = ensureBroker(cap);
        g.addEdge('DEPENDS_ON', s.node.id, broker.node.id, { protocol: cap === 'kafka' || cap === 'nats' ? 'KAFKA' : 'RABBITMQ', meta: { evidence: 'import', confidence: 0.6 } });
      }
    }
    // env / compose hints for brokers
    for (const key of [...s.envKeys, ...Object.keys(s.cand.compose?.env ?? {})]) {
      if (/KAFKA|BROKERS?/i.test(key) && !/RABBIT/i.test(key)) g.addEdge('DEPENDS_ON', s.node.id, ensureBroker('kafka').node.id, { protocol: 'KAFKA', meta: { evidence: 'env', envKey: key, confidence: 0.5 } });
      if (/RABBIT|AMQP/i.test(key)) g.addEdge('DEPENDS_ON', s.node.id, ensureBroker('rabbitmq').node.id, { protocol: 'RABBITMQ', meta: { evidence: 'env', envKey: key, confidence: 0.5 } });
    }

    // ------------------------------------------------------------ database
    const usesDb = s.capabilities.has('db') || s.tables.length > 0 || [...s.envKeys].some((k) => /DATABASE_URL|DB_HOST|POSTGRES|PG_|MYSQL|MONGO/i.test(k)) || Object.keys(s.cand.compose?.env ?? {}).some((k) => /DATABASE_URL|DB_HOST|POSTGRES|PG_|MYSQL|MONGO/i.test(k));
    if (usesDb) {
      let db: InfraCtx | undefined = dbForService(s);
      if (!db) {
        const realDbs = ctx.infra.filter((d) => d.node.kind === 'database' && !d.node.meta.cache && !d.node.meta.inferred);
        const tech = inferDbTech(s);
        const sameTech = realDbs.filter((d) => d.cand.tech === tech);
        if (sameTech.length === 1) db = sameTech[0];
        else if (realDbs.length === 1) db = realDbs[0];
        else if (s.tables.length && ctx.infra.some((d) => d.node.kind === 'database')) {
          // choose the db that already holds most of the referenced tables
          let best: { db: InfraCtx; hits: number } | undefined;
          for (const d of ctx.infra.filter((d) => d.node.kind === 'database')) {
            const names = new Set(g.children(d.node.id).length ? [] : []);
            void names;
            const tbls = g.edgesFrom(d.node.id, 'HAS_TABLE').map((e) => g.getNode(e.to)!.name.toLowerCase());
            const hits = s.tables.filter((t) => tbls.some((n) => tableMatches(n, t.name))).length;
            if (hits && (!best || hits > best.hits)) best = { db: d, hits };
          }
          db = best?.db;
        }
        if (!db) {
          const inferredForService = ctx.infra.find((d) => d.cand.id === `${s.cand.id}-db`);
          db = inferredForService ?? (ctx.infra.find((d) => d.cand.id === 'database') ?? createDb(g, ctx, s));
        }
      }
      const tableNodes = new Map<string, GraphNode>();
      for (const e of g.edgesFrom(db.node.id, 'HAS_TABLE')) {
        const t = g.getNode(e.to)!;
        tableNodes.set(t.name.toLowerCase(), t);
      }
      const touched = new Map<string, { node: GraphNode; ops: Set<string>; sources: { file: string; line: number; fnId?: string; op?: string }[] }>();
      // explicit table names (snake_case from __tablename__/@Table/SQL) first, then model names (PascalCase) that may map onto them
      const orderedTables = [...s.tables].sort((a, b) => Number(/^[A-Z]/.test(a.name)) - Number(/^[A-Z]/.test(b.name)));
      for (const t of orderedTables) {
        let node = [...tableNodes.entries()].find(([n]) => tableMatches(n, t.name))?.[1];
        if (!node) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t.name) || t.name.length > 40) continue;
          node = addTable(g, db.node.id, { name: toSnake(t.name), columns: [], source: { file: t.file, line: t.line } });
          node.meta.inferred = true;
          tableNodes.set(node.name.toLowerCase(), node);
        }
        const rec = touched.get(node.id) ?? { node, ops: new Set(), sources: [] };
        rec.ops.add(t.op);
        if (rec.sources.length < 12 || t.fnId) rec.sources.push({ file: t.file, line: t.line, fnId: t.fnId, op: t.op });
        touched.set(node.id, rec);
      }
      for (const rec of touched.values()) {
        g.addEdge('READS_WRITES', s.node.id, rec.node.id, { protocol: 'DB', meta: { ops: [...rec.ops], sources: rec.sources, evidence: 'ast', confidence: 0.8 } });
      }
      g.addEdge('DEPENDS_ON', s.node.id, db.node.id, {
        protocol: 'DB',
        meta: { tables: [...touched.values()].map((r) => r.node.name), evidence: s.tables.length ? 'ast' : 'import', confidence: s.tables.length ? 0.9 : 0.6, tech: db.cand.tech },
      });
    }
    // caches (redis) via env or deps
    const redis = ctx.infra.find((d) => d.node.meta.cache || d.cand.tech === 'redis');
    if (redis && ([...s.envKeys].some((k) => /REDIS/i.test(k)) || Object.keys(s.cand.compose?.env ?? {}).some((k) => /REDIS/i.test(k)) || deps.some((d) => /^(redis|ioredis|aioredis|go-redis|jedis|lettuce)$/i.test(d)))) {
      g.addEdge('DEPENDS_ON', s.node.id, redis.node.id, { protocol: 'DB', meta: { evidence: 'env', confidence: 0.6, tech: 'redis' } });
    }
    // ------------------------------------------------------------ compose depends_on (weakest evidence)
    for (const dep of s.cand.compose?.dependsOn ?? []) {
      const svc = ctx.services.find((o) => o.cand.compose?.serviceName === dep);
      const inf = ctx.infra.find((i) => i.cand.name === dep);
      const target = svc?.node ?? inf?.node;
      if (!target || target.id === s.node.id) continue;
      const already = g.edgesFrom(s.node.id, 'DEPENDS_ON').some((e) => e.to === target.id);
      if (already) continue;
      const protocol: Protocol = target.kind === 'database' ? 'DB' : target.kind === 'broker' ? (target.meta.tech === 'rabbitmq' ? 'RABBITMQ' : 'KAFKA') : 'HTTP';
      g.addEdge('DEPENDS_ON', s.node.id, target.id, { protocol, meta: { evidence: 'compose', confidence: 0.3 } });
    }
  }
  // gateway containers (nginx etc.) with no code: link to services mentioned in their env
  for (const i of ctx.infra.filter((i) => i.node.kind === 'service')) {
    for (const [k, v] of Object.entries(i.cand.env)) {
      const p = parseUrl(v);
      const svc = p.host ? findServiceByAlias(p.host) : findServiceByAlias(k);
      if (svc) g.addEdge('DEPENDS_ON', i.node.id, svc.node.id, { protocol: 'REST', meta: { evidence: 'compose-env', envKey: k, confidence: 0.5 } });
    }
    for (const dep of i.cand.dependsOn) {
      const svc = ctx.services.find((o) => o.cand.compose?.serviceName === dep);
      if (svc) g.addEdge('DEPENDS_ON', i.node.id, svc.node.id, { protocol: 'REST', meta: { evidence: 'compose', confidence: 0.4 } });
    }
  }
  // Fill in producer -> consumer summary on DEPENDS_ON broker edges (used by inspector)
  for (const t of g.nodesOfKind('topic')) {
    t.meta.producerNames = (t.meta.producers as string[]).map((id) => g.getNode(id)?.displayName ?? id);
    t.meta.consumerNames = (t.meta.consumers as string[]).map((id) => g.getNode(id)?.displayName ?? id);
  }
}

function createDb(g: GraphBuilder, ctx: AnalysisContext, s: ServiceCtx): InfraCtx {
  const tech = inferDbTech(s);
  const id = `${s.cand.id}-db`;
  const cand: InfraCandidate = { id, name: `${s.cand.name}-db`, tech: tech as any, kind: 'database', env: { __inferred: '1' }, dependsOn: [] };
  const node = g.addNode({ id: `db:${id}`, kind: 'database', name: cand.name, displayName: `${s.node.displayName} DB`, serviceKind: 'database', meta: { tech, inferred: true } });
  const ictx: InfraCtx = { cand, node, aliases: new Set([cand.name.replace(/[^a-z0-9]/g, '')]) };
  ctx.infra.push(ictx);
  return ictx;
}

function pushUnique<T>(arr: T[], v: T) {
  if (!arr.includes(v)) arr.push(v);
}

export function parseUrl(raw: string): { scheme?: string; host?: string; port?: string; path: string; placeholder?: string } {
  let s = raw.trim();
  let placeholder: string | undefined;
  const ph = s.match(/^\{\{([^}]+)\}\}/);
  if (ph) {
    placeholder = ph[1];
    s = s.slice(ph[0].length);
  }
  const m = s.match(/^([a-z][a-z0-9+.-]*):\/\/([^/:?#\s{}]+)(?::(\d+|\{\{[^}]+\}\}))?([^?#\s]*)/i);
  if (m) return { scheme: m[1].toLowerCase(), host: m[2], port: m[3]?.replace(/[{}]/g, ''), path: cleanPath(m[4] ?? ''), placeholder };
  // host:port/path without scheme
  const m2 = s.match(/^([a-z0-9.-]+):(\d+)([^?#\s]*)/i);
  if (m2 && !placeholder) return { host: m2[1], port: m2[2], path: cleanPath(m2[3] ?? ''), placeholder };
  // remaining: path (maybe after placeholder)
  const pathOnly = s.replace(/^\/*/, '/');
  const inner = pathOnly.match(/^\/?\{\{([^}]+)\}\}(.*)$/);
  if (inner) return { placeholder: placeholder ?? inner[1], path: cleanPath(inner[2]) };
  return { path: cleanPath(pathOnly === '/' && !s ? '' : pathOnly), placeholder };
}
function cleanPath(p: string): string {
  return p.replace(/\{\{[^}]+\}\}/g, '*').replace(/\/+/g, '/').replace(/\/$/, '') || (p ? '/' : '');
}

function matchEndpoint(target: ServiceCtx, method: string, callPath: string) {
  const norm = (p: string) => p.replace(/\{[^}]+\}|:[A-Za-z0-9_]+|<[^>]+>|\*/g, '*').replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  const cp = norm(callPath);
  const cpSegs = cp.split('/').filter(Boolean);
  let best: (typeof target.endpoints)[number] | undefined;
  let bestScore = -1;
  for (const ep of target.endpoints) {
    if (ep.method !== 'ANY' && method !== 'ANY' && ep.method !== method) continue;
    const es = norm(ep.path).split('/').filter(Boolean);
    // allow call path to have a prefix (e.g. /api) — compare suffix-aligned
    for (let offset = 0; offset <= Math.max(0, cpSegs.length - es.length); offset++) {
      const slice = cpSegs.slice(offset, offset + es.length);
      if (slice.length !== es.length) break;
      let ok = true;
      let score = 0;
      for (let i = 0; i < es.length; i++) {
        if (es[i] === '*' || slice[i] === '*') score += 1;
        else if (es[i].toLowerCase() === slice[i].toLowerCase()) score += 3;
        else {
          ok = false;
          break;
        }
      }
      if (ok && offset === 0) score += 2;
      if (ok && score > bestScore) {
        best = ep;
        bestScore = score;
      }
    }
  }
  return best;
}

function tableMatches(existing: string, ref: string): boolean {
  const a = existing.toLowerCase();
  const b = toSnake(ref).toLowerCase();
  if (a === b) return true;
  const sing = (x: string) => x.replace(/ies$/, 'y').replace(/(s|es)$/, '');
  return sing(a) === sing(b) || a === b + 's' || b === a + 's' || a === b + 'es' || b === a + 'es';
}
function toSnake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase();
}
function normalizeJoin(file: string, spec: string): string {
  const parts = file.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg) parts.push(seg);
  }
  return parts.join('/');
}
function guessExternalName(host: string): string {
  const parts = host.split('.').filter((p) => !/^(api|www|app|sandbox|test|staging|prod|checkout|graph|hooks|v\d+)$/i.test(p));
  const core = parts.length >= 2 ? parts[parts.length - 2] : parts[0] ?? host;
  return humanize(core);
}
