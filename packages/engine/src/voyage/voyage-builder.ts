/**
 * Voyage Engine (V0.2 — Follow the Flow).
 *
 * Builds Voyages — the path a business action / data object takes through the software —
 * from the Knowledge Graph: entry points (doors, consumers) → call graph → cross-service
 * routes → messaging → storage. Every step carries evidence and a confidence.
 *
 * Deterministic. Static analysis; example values are synthetic and labelled as such.
 */
import type { GraphEdge, GraphNode, KnowledgeGraph } from '../graph/types.js';
import { humanize } from '../graph/builder.js';
import type { Building, ConfidenceLabel, Evidence, Voyage, VoyageField, VoyageObject, VoyageStep, VoyageTransport, World } from '../world/types.js';
import { protocolToRoad } from '../world/mapper.js';

const MAX_STEPS = 40;
const MAX_DEPTH = 12;
export const DATA_NOTE = 'Example data — values are synthetic or taken from schemas / API examples. Never production data.';

interface FnInfo {
  node: GraphNode;
  serviceId: string;
  file: string;
  line: number;
  endLine: number;
}
interface FnEvent {
  line: number;
  kind: 'call' | 'http' | 'produce' | 'db' | 'external';
  edge: GraphEdge;
  /** per-access operation for db events (read | write | unknown) when known for this function */
  op?: string;
  /** concrete code location of the access (db events) */
  source?: { file: string; line?: number };
}

class Ctx {
  nodes = new Map<string, GraphNode>();
  out = new Map<string, GraphEdge[]>();
  in = new Map<string, GraphEdge[]>();
  parent = new Map<string, string>();
  fnsByFile = new Map<string, FnInfo[]>();
  fnInfo = new Map<string, FnInfo>();
  buildingByNode = new Map<string, Building>();
  machineLoc = new Map<string, { building: Building; floorIndex: number; roomName: string; machineId: string }>();
  events = new Map<string, FnEvent[]>();
  serviceOf = new Map<string, string>();
  constructor(public g: KnowledgeGraph, public world: World) {
    for (const n of g.nodes) this.nodes.set(n.id, n);
    for (const e of g.edges) {
      (this.out.get(e.from) ?? this.out.set(e.from, []).get(e.from)!).push(e);
      (this.in.get(e.to) ?? this.in.set(e.to, []).get(e.to)!).push(e);
      if (e.kind === 'CONTAINS') this.parent.set(e.to, e.from);
    }
    for (const b of world.buildings) {
      this.buildingByNode.set(b.nodeId, b);
      b.floors.forEach((f, fi) => f.rooms.forEach((r) => r.machines.forEach((m) => this.machineLoc.set(m.nodeId, { building: b, floorIndex: fi, roomName: r.name, machineId: m.id }))));
    }
    for (const n of g.nodes) {
      if (n.kind !== 'function' || !n.source) continue;
      const svc = this.svcOf(n.id);
      if (!svc) continue;
      const info: FnInfo = { node: n, serviceId: svc, file: n.source.file, line: n.source.line ?? 0, endLine: n.source.endLine ?? n.source.line ?? 0 };
      this.fnInfo.set(n.id, info);
      (this.fnsByFile.get(info.file) ?? this.fnsByFile.set(info.file, []).get(info.file)!).push(info);
    }
    for (const arr of this.fnsByFile.values()) arr.sort((a, b) => a.line - b.line);
    this.indexEvents();
  }
  svcOf(id: string): string | undefined {
    if (this.serviceOf.has(id)) return this.serviceOf.get(id);
    let cur: string | undefined = id;
    let guard = 0;
    while (cur && guard++ < 20) {
      const n = this.nodes.get(cur);
      if (n && (n.kind === 'service' || n.kind === 'database' || n.kind === 'broker' || n.kind === 'external')) {
        this.serviceOf.set(id, cur);
        return cur;
      }
      cur = this.parent.get(cur);
    }
    return undefined;
  }
  /** innermost function containing file:line */
  locate(file: string, line?: number): FnInfo | undefined {
    const arr = this.fnsByFile.get(file);
    if (!arr || !line) return undefined;
    let best: FnInfo | undefined;
    for (const f of arr) {
      if (f.line <= line && line <= Math.max(f.endLine, f.line)) {
        if (!best || f.endLine - f.line <= best.endLine - best.line) best = f;
      }
    }
    return best;
  }
  private addEvent(fnId: string, ev: FnEvent) {
    (this.events.get(fnId) ?? this.events.set(fnId, []).get(fnId)!).push(ev);
  }
  private indexEvents() {
    for (const e of this.g.edges) {
      if (e.kind === 'CALLS') {
        const src = e.meta.source as { file: string; line?: number } | undefined;
        this.addEvent(e.from, { line: src?.line ?? 0, kind: 'call', edge: e });
      } else if (e.kind === 'DEPENDS_ON') {
        const src = e.meta.source as { file: string; line?: number } | undefined;
        if (!src) continue;
        const fn = this.locate(src.file, src.line);
        if (!fn) continue;
        const to = this.nodes.get(e.to);
        if (!to) continue;
        if (to.kind === 'broker') {
          if (e.meta.role === 'producer') this.addEvent(fn.node.id, { line: src.line ?? 0, kind: 'produce', edge: e });
        } else if (to.kind === 'external') this.addEvent(fn.node.id, { line: src.line ?? 0, kind: 'external', edge: e });
        else if (to.kind === 'service' && e.protocol !== 'INTERNAL' && e.protocol !== 'DB') this.addEvent(fn.node.id, { line: src.line ?? 0, kind: 'http', edge: e });
      } else if (e.kind === 'READS_WRITES') {
        const sources = (e.meta.sources as { file: string; line: number; fnId?: string; op?: string }[] | undefined) ?? [];
        const seen = new Set<string>();
        for (const s of sources) {
          const fn = s.fnId ? this.fnInfo.get(s.fnId) : this.locate(s.file, s.line);
          if (!fn || seen.has(fn.node.id)) continue;
          seen.add(fn.node.id);
          this.addEvent(fn.node.id, { line: s.line, kind: 'db', edge: e, op: s.op, source: { file: s.file, line: s.line } });
        }
      }
    }
    for (const arr of this.events.values()) arr.sort((a, b) => a.line - b.line);
  }
  building(nodeId: string): Building | undefined {
    return this.buildingByNode.get(nodeId);
  }
  road(fromB: string, toB: string, protocol?: string) {
    const type = protocol ? protocolToRoad(protocol as any).type : undefined;
    return this.world.roads.find((r) => ((r.from === fromB && r.to === toB) || (type === 'railway' || type === 'logistics' || type === 'pipe' ? r.from === toB && r.to === fromB : false)) && (!type || r.type === type));
  }
}

// ---------------------------------------------------------------- example values
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36).toUpperCase().slice(0, 4).padStart(4, '0');
};
export function exampleValue(field: string, objectHint = ''): string {
  const f = field.toLowerCase();
  const prefix = (f.replace(/_?id$/i, '') || objectHint || 'obj').replace(/[^a-z]/g, '').slice(0, 3).toUpperCase() || 'OBJ';
  if (/^(id|uuid)$/.test(f)) return `${(objectHint || 'obj').replace(/[^a-z]/gi, '').slice(0, 3).toUpperCase() || 'OBJ'}-${hash(field + objectHint)}`;
  if (/(_|^)(id|uuid|ref)$/.test(f) || /Id$|Ref$/.test(field)) return `${prefix}-${hash(field)}`;
  if (/amount|total|balance|price|sum/.test(f)) return '100.00';
  if (/fee|tax|commission/.test(f)) return '2.90';
  if (/currency/.test(f)) return 'EUR';
  if (/country/.test(f)) return 'PT';
  if (/status|state/.test(f)) return 'CREATED';
  if (/outcome|decision/.test(f)) return 'APPROVE';
  if (/score|rating|level|risk/.test(f)) return '23';
  if (/count|qty|quantity|number|num$/.test(f)) return '3';
  if (/email/.test(f)) return 'ana@example.com';
  if (/phone|mobile|msisdn/.test(f)) return '+351 91 000 0000';
  if (/(^|_)name$|title/.test(f)) return 'Ana Lima';
  if (/description|reason|note|comment|body|subject/.test(f)) return 'Example text';
  if (/url|uri|link/.test(f)) return 'https://example.com';
  if (/token|secret|password|key|cvv|pan|card_number|authorization/.test(f)) return '••••••';
  if (/_at$|At$|date|time|timestamp/.test(f)) return '2026-08-18T09:30:00Z';
  if (/^(is|has|can|should|enabled|active|verified|frozen|deleted)/.test(f)) return 'true';
  if (/type|kind|category|channel|method|provider|last4/.test(f)) return f.includes('last4') ? '4242' : 'STANDARD';
  return 'example';
}
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_').toLowerCase();
const fieldMatchesColumn = (field: string, col: string) => {
  const a = snake(field);
  const b = col.toLowerCase();
  return a === b || a.replace(/_?id$/, '') === b.replace(/_?id$/, '') && (a.endsWith('id') && b.endsWith('id')) || (a === 'id' && b === 'id');
};

// ---------------------------------------------------------------- naming
const VERB: Record<string, string> = { POST: 'Create', PUT: 'Update', PATCH: 'Update', DELETE: 'Delete', GET: 'Get', ANY: 'Handle', WS: 'Stream', PROXY: 'Route' };
function singular(w: string) {
  if (/ies$/.test(w)) return w.replace(/ies$/, 'y');
  if (/(ses|xes|ches|shes)$/.test(w)) return w.replace(/es$/, '');
  if (/s$/.test(w) && !/ss$/.test(w)) return w.replace(/s$/, '');
  return w;
}
export function nameForEndpoint(method: string, path: string, operationId?: string, summary?: string): string {
  if (summary && summary.length < 40) return summary.replace(/\.$/, '').replace(/\b(a|an|the)\b\s*/gi, '').split(/\s+/).map((w) => (w.length > 2 && w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
  if (operationId) return humanize(operationId);
  const segs = path.split('/').filter((s) => s && !/^(api|v\d+|internal|public)$/i.test(s));
  const params = segs.filter((s) => /^[:{<]/.test(s));
  const words = segs.filter((s) => !/^[:{<]/.test(s));
  const last = words[words.length - 1] ?? 'root';
  const prev = words[words.length - 2];
  const endsWithParam = /^[:{<]/.test(segs[segs.length - 1] ?? '');
  let verb = VERB[method] ?? humanize(method);
  if (method === 'GET') verb = endsWithParam || params.length ? 'Get' : 'List';
  // POST /payments/{id}/capture -> Capture Payment; but POST /owners/{id}/pets/{petId}/visits -> Add Visit (plural noun = sub-resource)
  if (method === 'POST' && prev && params.length && !endsWithParam) return /s$/.test(last) && !/ss$/.test(last) ? `Add ${humanize(singular(last))}` : `${humanize(last)} ${humanize(singular(prev))}`;
  const noun = method === 'GET' && !endsWithParam && !params.length ? humanize(last) : humanize(singular(last));
  if (/^(health|ping|status|ready|live)$/i.test(last)) return `Health check`;
  return `${verb} ${noun}`;
}
export function iconFor(name: string): string {
  const n = name.toLowerCase();
  if (/refund|reverse|chargeback/.test(n)) return '↩️';
  if (/withdraw|payout|transfer/.test(n)) return '💸';
  if (/pay|charge|capture|checkout|invoice|settle/.test(n)) return '💳';
  if (/card|issue|freeze/.test(n)) return '🪪';
  if (/kyc|verif|identity|onboard|document/.test(n)) return '🛂';
  if (/login|auth|token|password|session/.test(n)) return '🔐';
  if (/user|customer|account|profile|member/.test(n)) return '👤';
  if (/notif|email|sms|message|alert|webhook/.test(n)) return '📨';
  if (/risk|fraud|score|rule/.test(n)) return '🛡️';
  if (/order|cart|product|catalog/.test(n)) return '🛒';
  if (/report|export|statement|analytics/.test(n)) return '📊';
  if (/health|ping|status/.test(n)) return '🩺';
  if (/ledger|balance|entry|batch/.test(n)) return '📒';
  if (/consume|event|listen|on /.test(n)) return '📦';
  return '🧭';
}
export function confidenceLabel(c: number): ConfidenceLabel {
  return c >= 0.85 ? 'confirmed' : c >= 0.6 ? 'likely' : c >= 0.35 ? 'inferred' : 'unknown';
}

// ---------------------------------------------------------------- builder
export function buildVoyages(graph: KnowledgeGraph, world: World): Voyage[] {
  const ctx = new Ctx(graph, world);
  const voyages: Voyage[] = [];
  const seenOrigins = new Set<string>();

  // entry points 1: doors (endpoints)
  for (const b of world.buildings) {
    for (const door of b.doors) {
      const ep = ctx.nodes.get(door.nodeId);
      if (!ep) continue;
      if (/health|ping|ready|live|metrics/i.test(door.path) && door.method === 'GET') continue;
      const v = buildFromEndpoint(ctx, b, ep);
      if (v && !seenOrigins.has(v.origin.nodeId)) {
        seenOrigins.add(v.origin.nodeId);
        voyages.push(v);
      }
    }
  }
  // entry points 2: message consumers (topic -> service) not already reached
  for (const e of graph.edges.filter((e) => e.kind === 'CONSUMES')) {
    const topic = ctx.nodes.get(e.from);
    const svcB = ctx.building(e.to);
    if (!topic || !svcB) continue;
    const src = e.meta.source as { file: string; line?: number } | undefined;
    const fn = src ? ctx.locate(src.file, src.line) : undefined;
    const originId = `consume:${e.to}:${topic.id}`;
    if (seenOrigins.has(originId)) continue;
    seenOrigins.add(originId);
    const v = buildFromConsumer(ctx, svcB, topic, e, fn);
    if (v) voyages.push(v);
  }
  // rank & suggest
  voyages.sort((a, b) => b.stats.services - a.stats.services || b.steps.length - a.steps.length || b.confidence - a.confidence);
  const usedIcons = new Set<string>();
  let suggested = 0;
  for (const v of voyages) {
    const meaningful = v.steps.length >= 3 && v.stats.services >= 2;
    if (meaningful && suggested < 8 && (!usedIcons.has(v.icon) || suggested < 4)) {
      v.suggested = true;
      usedIcons.add(v.icon);
      suggested++;
    }
  }
  if (!voyages.some((v) => v.suggested)) voyages.slice(0, 5).forEach((v) => (v.suggested = true));
  return voyages;
}

class VoyageState {
  steps: VoyageStep[] = [];
  fields = new Map<string, VoyageField>();
  objects = new Map<string, VoyageObject>();
  visited = new Set<string>();
  buildingIds: string[] = [];
  roadIds = new Set<string>();
  constructor(public ctx: Ctx) {}
  hasField(name: string) {
    return this.fields.has(snake(name));
  }
  addField(name: string, origin: VoyageField['origin'], step: number, kind: VoyageFieldEvent['kind'], objectHint = '', value?: string, detail?: string, buildingId?: string) {
    const key = snake(name);
    let f = this.fields.get(key);
    if (!f) {
      f = { name, origin, exampleValue: value ?? exampleValue(name, objectHint), events: [], buildingIds: [] };
      this.fields.set(key, f);
    }
    if (kind === 'stored' && f.events.some((e) => e.step === step && e.kind === 'stored' && e.detail === detail)) return f;
    if (value !== undefined && kind === 'changed') {
      detail = detail ?? `${f.exampleValue} → ${value}`;
      f.exampleValue = value;
    }
    f.events.push({ step, kind, detail, value: value ?? f.exampleValue });
    if (buildingId && !f.buildingIds.includes(buildingId)) f.buildingIds.push(buildingId);
    return f;
  }
  /** fields the persistence layer assigns (@GeneratedValue…): never input, created when stored */
  generated = new Set<string>();
  /** field -> storage column when they differ (@Column(name = "visit_date")) */
  fieldColumn = new Map<string, string>();
  addObject(name: string, step: number, fields: string[] = []) {
    if (!name || /^(any|unknown|void|string|number|boolean|object)$/i.test(name)) return;
    const node = [...this.ctx.nodes.values()].find((n) => n.kind === 'object' && n.name === name);
    const existing = this.objects.get(name);
    const schemaFields = (node?.meta.fields as string[] | undefined) ?? [];
    for (const gf of (node?.meta.generated as string[] | undefined) ?? []) this.generated.add(snake(gf));
    for (const [f, c] of Object.entries((node?.meta.columns as Record<string, string> | undefined) ?? {})) this.fieldColumn.set(snake(f), c.toLowerCase());
    if (!existing) this.objects.set(name, { name, nodeId: node?.id, fields: [...new Set([...schemaFields, ...fields])], firstStep: step });
    else for (const f of fields) if (!existing.fields.includes(f)) existing.fields.push(f);
    return this.objects.get(name);
  }
  /** the fields of an object a caller can actually supply (generated ones excluded) */
  inputFields(name: string): string[] {
    return (this.objects.get(name)?.fields ?? []).filter((f) => !this.generated.has(snake(f)));
  }
  columnFor(field: string, cols: string[]): string | undefined {
    const mapped = this.fieldColumn.get(snake(field));
    if (mapped) return cols.find((c) => c.toLowerCase() === mapped) ?? mapped;
    return cols.find((c) => fieldMatchesColumn(field, c));
  }
  pushStep(s: Omit<VoyageStep, 'index' | 'confidenceLabel'>): VoyageStep {
    const step: VoyageStep = { ...s, index: this.steps.length, confidenceLabel: confidenceLabel(s.confidence) };
    this.steps.push(step);
    if (!this.buildingIds.includes(step.buildingId)) this.buildingIds.push(step.buildingId);
    if (step.transport?.roadId) this.roadIds.add(step.transport.roadId);
    return step;
  }
}
type VoyageFieldEvent = VoyageField['events'][number];

function coreType(t?: string): string | undefined {
  if (!t) return undefined;
  const m = t.match(/^(?:Promise<)?\s*([A-Z][A-Za-z0-9]+)/);
  if (m) return m[1];
  return undefined;
}
function fieldsFromTypeLiteral(t?: string): string[] {
  if (!t || !t.startsWith('{')) return [];
  return [...t.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*\??:/g)].map((m) => m[1]);
}
function evidenceForEdge(e: GraphEdge, text: string): Evidence {
  const ev = String(e.meta.evidence ?? 'ast');
  const kind: Evidence['kind'] = ev === 'ast' || ev === 'regex' || ev === 'path' ? 'ast' : ev === 'openapi' ? 'openapi' : ev === 'env' || ev === 'compose-env' ? 'env' : ev === 'compose' ? 'compose' : ev === 'sdk' ? 'sdk' : ev === 'import' ? 'import' : 'inferred';
  return { kind, text, source: e.meta.source as Evidence['source'] };
}

/** Add a function step (and recursively its events). */
function visitFunction(st: VoyageState, fnId: string, parent: number | null, transport: VoyageTransport | undefined, depth: number, entryEvidence: Evidence[], confidence: number, entryKind: VoyageStep['kind'] = 'call', inputHint?: string): VoyageStep | undefined {
  const ctx = st.ctx;
  const info = ctx.fnInfo.get(fnId);
  if (!info || st.steps.length >= MAX_STEPS || depth > MAX_DEPTH) return undefined;
  const fn = info.node;
  const b = ctx.building(info.serviceId);
  if (!b) return undefined;
  const loc = ctx.machineLoc.get(fnId);
  const meta = fn.meta as { qualified?: string; params?: string[]; paramTypes?: string[]; returnType?: string; writes?: string[]; writeValues?: Record<string, string>; reads?: string[]; objects?: string[] };
  const cycle = st.visited.has(fnId);
  st.visited.add(fnId);
  const stepIdx = st.steps.length;
  const inputObj = inputHint ?? coreType(meta.paramTypes?.find((t) => coreType(t) && !/^(Request|Response|Context|FastifyRequest|FastifyReply|NextFunction)$/.test(coreType(t)!)));
  const outputObj = coreType(meta.returnType);
  const created: string[] = [];
  const changed: string[] = [];
  const read: string[] = [];
  // input object fields from type literal params
  for (const t of meta.paramTypes ?? []) for (const f of fieldsFromTypeLiteral(t)) if (!st.hasField(f)) { st.addField(f, 'input', stepIdx, 'input', inputObj ?? '', undefined, undefined, b.id); }
  if (inputObj) {
    const o = st.addObject(inputObj, stepIdx);
    for (const f of o ? st.inputFields(o.name) : []) if (!st.hasField(f)) st.addField(f, 'input', stepIdx, 'input', inputObj, undefined, undefined, b.id);
  }
  for (const r of meta.reads ?? []) {
    if (st.hasField(r)) {
      st.addField(r, 'input', stepIdx, 'read', inputObj ?? '', undefined, undefined, b.id);
      read.push(r);
    }
  }
  const carried: string[] = [];
  for (const w of meta.writes ?? []) {
    const rawVal = meta.writeValues?.[w];
    const fromParam = rawVal?.startsWith('@param:') ? rawVal.slice(7) : undefined;
    const val = fromParam ? undefined : rawVal;
    if (st.hasField(w)) {
      if (fromParam) {
        // overwritten from a handler parameter (path variable / query): visit.setPetId(petId)
        st.addField(w, 'input', stepIdx, 'changed', outputObj ?? '', st.fields.get(snake(w))?.exampleValue, `set from parameter ${fromParam}`, b.id);
        changed.push(w);
      } else if (val !== undefined) {
        st.addField(w, 'input', stepIdx, 'changed', outputObj ?? '', val, undefined, b.id);
        changed.push(w);
      } else {
        // copied into another object (e.g. RiskRequest built from the payment input): carried, not mutated
        st.addField(w, 'input', stepIdx, 'passed', outputObj ?? '', undefined, outputObj ? `into ${outputObj}` : undefined, b.id);
        carried.push(w);
      }
    } else {
      st.addField(w, 'generated', stepIdx, 'created', outputObj ?? inputObj ?? '', val, fromParam ? `from parameter ${fromParam}` : undefined, b.id);
      created.push(w);
    }
  }
  if (outputObj) st.addObject(outputObj, stepIdx, meta.writes ?? []);
  const step = st.pushStep({
    parent,
    kind: entryKind,
    title: b.name,
    operation: fn.name.startsWith('handler ') ? fn.name : `${meta.qualified ?? fn.name}()`,
    buildingId: b.id,
    nodeId: fnId,
    machineId: loc?.machineId,
    roomName: loc?.roomName,
    floorIndex: loc?.floorIndex,
    transport,
    input: inputObj,
    output: outputObj,
    fieldsCreated: created,
    fieldsChanged: changed,
    fieldsRead: read,
    writes: [],
    reads: [],
    calls: [],
    source: fn.source,
    evidence: [...entryEvidence, { kind: 'ast', text: `${fn.source?.file.split('/').pop()}:${fn.source?.line} — ${fn.name.startsWith('handler ') ? fn.name : (meta.qualified ?? fn.name) + '()'} defined here`, source: fn.source }],
    confidence,
  });
  if (cycle) return step;
  // events
  for (const ev of ctx.events.get(fnId) ?? []) {
    if (st.steps.length >= MAX_STEPS) break;
    const e = ev.edge;
    if (ev.kind === 'call') {
      const callee = ctx.nodes.get(e.to);
      if (!callee) continue;
      step.calls.push(callee.displayName);
      if (st.visited.has(e.to)) continue;
      const src = e.meta.source as Evidence['source'];
      visitFunction(st, e.to, step.index, { type: 'internal', protocol: 'INTERNAL', label: `calls ${callee.displayName}` }, depth + 1, [{ kind: 'ast', text: `${src?.file.split('/').pop()}:${src?.line} calls ${callee.displayName}`, source: src }], Math.min(confidence, 0.92));
    } else if (ev.kind === 'http') {
      const targetSvc = ctx.nodes.get(e.to)!;
      const tb = ctx.building(targetSvc.id);
      if (!tb) continue;
      const road = ctx.road(b.id, tb.id, e.protocol);
      const label = e.meta.method === 'PROXY' ? `proxy ${e.meta.proxyPrefix ?? ''}` : `${e.meta.method ?? 'HTTP'} ${e.meta.endpoint ?? e.meta.url ?? ''}`.trim();
      const transportT: VoyageTransport = { type: road?.type ?? protocolToRoad(e.protocol as any).type, protocol: String(e.protocol), label, roadId: road?.id, method: e.meta.method as string, endpoint: e.meta.endpoint as string };
      step.calls.push(`${tb.name} (${label})`);
      const conf = Math.min(confidence, Number(e.meta.confidence ?? 0.6));
      const ev1: Evidence = evidenceForEdge(e, `${(e.meta.source as any)?.file?.split('/').pop()}:${(e.meta.source as any)?.line} → ${label} on ${tb.name} (${e.meta.evidence})`);
      const epNode = e.meta.endpointId ? ctx.nodes.get(String(e.meta.endpointId)) : undefined;
      const handlerId = epNode?.meta.handlerId as string | undefined;
      const inputName = (epNode?.meta.input as string | undefined) ?? (e.meta.input as string | undefined);
      const outputName = (epNode?.meta.output as string | undefined) ?? (e.meta.output as string | undefined);
      if (inputName) { st.addObject(inputName, st.steps.length); for (const f of st.inputFields(inputName)) if (st.hasField(f)) st.addField(f, 'input', st.steps.length, 'passed', inputName, undefined, `→ ${tb.name}`, tb.id); }
      if (handlerId && ctx.fnInfo.has(handlerId) && !st.visited.has(handlerId)) {
        const child = visitFunction(st, handlerId, step.index, transportT, depth + 1, [ev1, { kind: 'openapi', text: `door ${epNode!.displayName} → handler ${ctx.nodes.get(handlerId)?.displayName}` }], conf, 'http', inputName);
        if (child && outputName) { child.output = child.output ?? outputName; st.addObject(outputName, child.index); }
      } else {
        // building-level stop
        const s2 = st.pushStep({ parent: step.index, kind: 'http', title: tb.name, operation: epNode ? `door ${epNode.displayName}` : label, buildingId: tb.id, nodeId: epNode?.id ?? targetSvc.id, transport: transportT, input: inputName, output: outputName, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], source: epNode?.source, evidence: [ev1], confidence: conf });
        if (outputName) st.addObject(outputName, s2.index);
        // continue into that service's handler-less doors? no; but follow its own events if endpoint has handler via other id
        void s2;
      }
    } else if (ev.kind === 'produce') {
      const broker = ctx.nodes.get(e.to)!;
      const bb = ctx.building(broker.id);
      if (!bb) continue;
      const topic = String(e.meta.topic ?? '');
      const road = ctx.road(b.id, bb.id, e.protocol);
      const transportT: VoyageTransport = { type: road?.type ?? protocolToRoad(e.protocol as any).type, protocol: String(e.protocol), label: `publish ${topic}`, roadId: road?.id, topic };
      step.calls.push(`publish ${topic}`);
      const topicNode = [...ctx.nodes.values()].find((n) => n.kind === 'topic' && n.name === topic && ctx.in.get(n.id)?.some((x) => x.from === broker.id));
      const s2 = st.pushStep({ parent: step.index, kind: 'message', title: bb.name, operation: `shipment · ${topic}`, buildingId: bb.id, nodeId: topicNode?.id ?? broker.id, transport: transportT, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], evidence: [evidenceForEdge(e, `${(e.meta.source as any)?.file?.split('/').pop()}:${(e.meta.source as any)?.line} publishes ${topic}`)], confidence: Math.min(confidence, Number(e.meta.confidence ?? 0.85)) });
      // consumers
      for (const c of ctx.g.edges.filter((x) => x.kind === 'CONSUMES' && x.from === topicNode?.id)) {
        const cb = ctx.building(c.to);
        if (!cb) continue;
        const src = c.meta.source as { file: string; line?: number } | undefined;
        const fn = src ? ctx.locate(src.file, src.line) : undefined;
        const road2 = ctx.road(cb.id, bb.id, c.protocol) ?? ctx.road(bb.id, cb.id, c.protocol);
        const t2: VoyageTransport = { type: road2?.type ?? transportT.type, protocol: String(c.protocol), label: `consume ${topic}`, roadId: road2?.id, topic };
        const evc: Evidence = { kind: 'ast', text: `${src?.file.split('/').pop()}:${src?.line} subscribes to ${topic}`, source: src };
        s2.calls.push(`${cb.name} consumes`);
        if (fn && !st.visited.has(fn.node.id)) visitFunction(st, fn.node.id, s2.index, t2, depth + 1, [evc], Math.min(confidence, 0.85), 'consume');
        else if (!fn) st.pushStep({ parent: s2.index, kind: 'consume', title: cb.name, operation: `consume ${topic}`, buildingId: cb.id, nodeId: c.to, transport: t2, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], evidence: [evc], confidence: Math.min(confidence, 0.8) });
      }
    } else if (ev.kind === 'db') {
      const table = ctx.nodes.get(e.to)!;
      const dbId = ctx.parent.get(table.id) ?? ctx.g.edges.find((x) => x.kind === 'HAS_TABLE' && x.to === table.id)?.from;
      const db = dbId ? ctx.building(dbId) : undefined;
      if (!db) continue;
      const ops = ev.op && ev.op !== 'unknown' ? [ev.op] : ((e.meta.ops as string[]) ?? ['unknown']);
      const isWrite = ops.includes('write') || ops.includes('unknown');
      const isRead = ops.includes('read');
      const cols = (ctx.out.get(table.id) ?? []).filter((x) => x.kind === 'HAS_COLUMN').map((x) => ctx.nodes.get(x.to)!.name);
      const road = ctx.road(b.id, db.id, 'DB');
      const transportT: VoyageTransport = { type: 'pipe', protocol: 'DB', label: `${isWrite ? 'WRITE' : 'READ'} ${table.name}`, roadId: road?.id };
      const stepIdx2 = st.steps.length;
      const storedCols: string[] = [];
      if (isWrite) {
        for (const f of st.fields.values()) {
          const col = st.columnFor(f.name, cols);
          if (col) { st.addField(f.name, f.origin, stepIdx2, 'stored', '', undefined, `${table.name}.${col}`, db.id); storedCols.push(col); }
        }
        // persistence-assigned fields (@GeneratedValue id, timestamps) come into existence here
        for (const gf of st.generated) {
          const col = st.columnFor(gf, cols);
          if (!col || st.hasField(gf)) continue;
          st.addField(gf, 'generated', stepIdx2, 'created', '', undefined, `assigned by ${db.name}`, db.id);
          st.addField(gf, 'generated', stepIdx2, 'stored', '', undefined, `${table.name}.${col}`, db.id);
          storedCols.push(col);
        }
      }
      step.calls.push(`${isWrite ? 'write' : 'read'} ${table.name}`);
      const s2 = st.pushStep({ parent: step.index, kind: 'db', title: db.name, operation: `${isWrite ? 'STORE → ' : 'RETRIEVE ← '}${table.name}`, buildingId: db.id, nodeId: table.id, transport: transportT, fieldsCreated: [], fieldsChanged: [], fieldsRead: isRead ? cols.slice(0, 12) : [], writes: isWrite ? [{ table: table.name, columns: [...new Set(storedCols.length ? storedCols : cols)] }] : [], reads: isRead ? [{ table: table.name }] : [], calls: [], source: table.source, evidence: [{ ...evidenceForEdge(e, `${ev.source ? ev.source.file.split('/').pop() + ':' + ev.source.line : ''} ${ops.join('/')} ${table.name}${table.source ? ` · schema ${table.source.file.split('/').pop()}:${table.source.line}` : ''}`), source: ev.source ?? (e.meta.source as Evidence['source']) }, ...(table.source ? [{ kind: 'schema' as const, text: `table ${table.name} defined in ${table.source.file.split('/').pop()}:${table.source.line}`, source: table.source }] : [])], confidence: Math.min(confidence, Number(e.meta.confidence ?? 0.8)) });
      void s2;
      // per-step reads: table columns that come back are 'read' fields
    } else if (ev.kind === 'external') {
      const ext = ctx.nodes.get(e.to)!;
      const xb = ctx.building(ext.id);
      if (!xb) continue;
      const road = ctx.road(b.id, xb.id, 'EXTERNAL');
      const label = e.meta.method ? `${e.meta.method} ${e.meta.endpoint ?? ''}`.trim() : e.meta.sdk ? `SDK ${e.meta.sdk}` : 'external call';
      step.calls.push(`${xb.name} (${label})`);
      st.pushStep({ parent: step.index, kind: 'external', title: xb.name, operation: label, buildingId: xb.id, nodeId: ext.id, transport: { type: 'bridge', protocol: 'EXTERNAL', label, roadId: road?.id }, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], evidence: [evidenceForEdge(e, `${(e.meta.source as any)?.file?.split('/').pop() ?? ''}:${(e.meta.source as any)?.line ?? ''} → ${xb.name} (${e.meta.evidence})`)], confidence: Math.min(confidence, Number(e.meta.confidence ?? 0.7)) });
    }
  }
  return step;
}

function finalize(st: VoyageState, id: string, name: string, origin: Voyage['origin'], description: string): Voyage | undefined {
  if (!st.steps.length) return undefined;
  const steps = st.steps;
  const last = steps[steps.length - 1];
  const dbWrites = steps.filter((s) => s.kind === 'db' && s.writes.length).length;
  const dbReads = steps.filter((s) => s.kind === 'db' && s.reads.length).length;
  const services = new Set(steps.map((s) => s.buildingId)).size;
  const conf = steps.reduce((a, s) => a + s.confidence, 0) / steps.length;
  const fields = [...st.fields.values()];
  const objects = [...st.objects.values()];
  const dest = steps.filter((s) => s.kind === 'db').map((s) => `${s.title} · ${s.operation.replace(/^(STORE → |RETRIEVE ← )/, '')}`).pop() ?? last.title;
  return {
    id,
    name,
    icon: iconFor(name),
    description,
    origin,
    destination: dest,
    steps,
    objects,
    fields,
    buildingIds: st.buildingIds,
    roadIds: [...st.roadIds],
    confidence: Math.round(conf * 100) / 100,
    confidenceLabel: confidenceLabel(conf),
    stats: { stops: steps.length, routes: steps.filter((s) => s.parent !== null && s.buildingId !== steps[s.parent!].buildingId).length, objectsChanged: objects.filter((o) => steps.some((s) => (s.output === o.name || s.input === o.name) && (s.fieldsCreated.length || s.fieldsChanged.length))).length, fieldsCreated: fields.filter((f) => f.origin === 'generated').length, dbWrites, dbReads, services },
    suggested: false,
    dataNote: DATA_NOTE,
  };
}

function buildFromEndpoint(ctx: Ctx, b: Building, ep: GraphNode): Voyage | undefined {
  const st = new VoyageState(ctx);
  const method = String(ep.meta.method ?? 'ANY');
  const path = String(ep.meta.path ?? '/');
  const name = nameForEndpoint(method, path, ep.meta.operationId as string | undefined, ep.meta.summary as string | undefined);
  const inputName = ep.meta.input as string | undefined;
  const outputName = ep.meta.output as string | undefined;
  const handlerId = ep.meta.handlerId as string | undefined;
  const entryEvidence: Evidence[] = [{ kind: ep.meta.spec ? 'openapi' : 'ast', text: `${ep.source ? ep.source.file.split('/').pop() + ':' + ep.source.line + ' — ' : ''}door ${ep.displayName}${ep.meta.spec ? ` (spec ${String(ep.meta.spec).split('/').pop()})` : ''}`, source: ep.source }];
  // step 0: the door itself
  if (inputName) {
    const o = st.addObject(inputName, 0);
    for (const f of o ? st.inputFields(o.name) : []) st.addField(f, 'input', 0, 'input', inputName, undefined, undefined, b.id);
  }
  const doorStep = st.pushStep({ parent: null, kind: 'entry', title: b.name, operation: `door ${ep.displayName}`, buildingId: b.id, nodeId: ep.id, transport: undefined, input: inputName, output: outputName, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], source: ep.source, evidence: entryEvidence, confidence: 1 });
  if (handlerId && ctx.fnInfo.has(handlerId)) {
    const child = visitFunction(st, handlerId, doorStep.index, { type: 'internal', protocol: 'INTERNAL', label: 'handled by' }, 1, [{ kind: 'ast', text: `route handler for ${ep.displayName}`, source: ctx.nodes.get(handlerId)?.source }], 0.95, 'call', inputName);
    if (child && outputName && !child.output) child.output = outputName;
  } else if (ep.meta.proxyTo && ctx.nodes.get(String(ep.meta.proxyTo))) {
    // gateway route table door: forward to the downstream door, then continue into its handler
    const target = ctx.nodes.get(String(ep.meta.proxyTo))!;
    const tsvc = ctx.svcOf(target.id) ?? String(ep.meta.proxyService);
    const tb = ctx.building(tsvc);
    if (tb) {
      const road = ctx.road(b.id, tb.id, 'REST');
      const label = `route ${ep.meta.routePrefix ?? ''}/** → ${tb.name}${ep.meta.strip ? ` (strip ${ep.meta.strip})` : ''}`;
      const transportT: VoyageTransport = { type: road?.type ?? 'road', protocol: 'REST', label, roadId: road?.id, method, endpoint: String(target.meta.path ?? '') };
      const ev: Evidence = { kind: 'compose', text: `${ep.source?.file.split('/').pop()}:${ep.source?.line} — gateway route ${ep.meta.route} forwards ${ep.meta.routePrefix}/** to ${tb.name}`, source: ep.source };
      const doorT = st.pushStep({ parent: doorStep.index, kind: 'http', title: tb.name, operation: `door ${target.displayName}`, buildingId: tb.id, nodeId: target.id, transport: transportT, input: inputName, output: outputName, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], source: target.source, evidence: [ev, { kind: ep.meta.spec || target.meta.spec ? 'openapi' : 'ast', text: `${target.source?.file.split('/').pop()}:${target.source?.line} — door ${target.displayName}`, source: target.source }], confidence: 0.85 });
      doorStep.calls.push(`${tb.name} (${label})`);
      const th = target.meta.handlerId as string | undefined;
      if (th && ctx.fnInfo.has(th)) {
        const child = visitFunction(st, th, doorT.index, { type: 'internal', protocol: 'INTERNAL', label: 'handled by' }, 2, [{ kind: 'ast', text: `route handler for ${target.displayName}`, source: ctx.nodes.get(th)?.source }], 0.9, 'call', inputName);
        if (child && outputName && !child.output) child.output = outputName;
      }
    }
  } else {
    // gateway proxies / no handler: follow the building's outgoing routes from doors? Use PROXY dependencies of the service that match this path
    for (const e of (ctx.out.get(b.nodeId) ?? []).filter((e) => e.kind === 'DEPENDS_ON' && e.meta.method === 'PROXY' && path.startsWith(String(e.meta.proxyPrefix ?? '')))) {
      const tb = ctx.building(e.to);
      if (!tb) continue;
      const road = ctx.road(b.id, tb.id, e.protocol);
      st.pushStep({ parent: doorStep.index, kind: 'http', title: tb.name, operation: `proxied to ${tb.name}`, buildingId: tb.id, nodeId: e.to, transport: { type: road?.type ?? 'road', protocol: String(e.protocol), label: `proxy ${e.meta.proxyPrefix}`, roadId: road?.id }, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], evidence: [evidenceForEdge(e, `proxy ${e.meta.proxyPrefix} → ${tb.name}`)], confidence: Number(e.meta.confidence ?? 0.6) });
    }
  }
  if (st.steps.length < 2 && !inputName) return undefined; // door with nothing behind it: not a voyage
  return finalize(st, `voyage:${ep.id}`, name, { kind: 'endpoint', label: ep.displayName, buildingId: b.id, nodeId: ep.id }, `${method} ${path} on ${b.name}${inputName ? ` · carries ${inputName}` : ''}`);
}

function buildFromConsumer(ctx: Ctx, b: Building, topic: GraphNode, edge: GraphEdge, fn?: FnInfo): Voyage | undefined {
  const st = new VoyageState(ctx);
  const brokerId = ctx.g.edges.find((e) => e.kind === 'HAS_TOPIC' && e.to === topic.id)?.from;
  const bb = brokerId ? ctx.building(brokerId) : undefined;
  const name = `On ${topic.name} → ${b.name}`;
  const src = edge.meta.source as { file: string; line?: number } | undefined;
  const ev: Evidence = { kind: 'ast', text: `${src?.file.split('/').pop()}:${src?.line} subscribes to ${topic.name}`, source: src };
  let originStep: VoyageStep;
  if (bb) originStep = st.pushStep({ parent: null, kind: 'entry', title: bb.name, operation: `shipment · ${topic.name}`, buildingId: bb.id, nodeId: topic.id, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], evidence: [ev], confidence: 0.9 });
  else originStep = st.pushStep({ parent: null, kind: 'entry', title: b.name, operation: `consume ${topic.name}`, buildingId: b.id, nodeId: b.nodeId, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], evidence: [ev], confidence: 0.9 });
  const road = bb ? ctx.road(b.id, bb.id, edge.protocol) : undefined;
  const t: VoyageTransport = { type: road?.type ?? 'railway', protocol: String(edge.protocol), label: `consume ${topic.name}`, roadId: road?.id, topic: topic.name };
  if (fn) visitFunction(st, fn.node.id, originStep.index, t, 1, [ev], 0.85, 'consume');
  else st.pushStep({ parent: originStep.index, kind: 'consume', title: b.name, operation: `consume ${topic.name}`, buildingId: b.id, nodeId: b.nodeId, transport: t, fieldsCreated: [], fieldsChanged: [], fieldsRead: [], writes: [], reads: [], calls: [], evidence: [ev], confidence: 0.8 });
  return finalize(st, `voyage:consume:${b.id}:${topic.id}`, name, { kind: 'topic', label: topic.name, buildingId: bb?.id ?? b.id, nodeId: topic.id }, `${b.name} reacts to ${topic.name}`);
}
