/**
 * Code.Voyage Benchmark runner.
 *
 * Analyzes a repository cold, builds the world + voyages, and scores every case of a suite
 * against its hand-written ground truth. Turns "looks about right" into numbers that can
 * regress: node recall, route precision / recall, false edges, evidence coverage.
 */
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { analyzeRepository } from '../analyzers/analyze.js';
import { mapWorld } from '../world/mapper.js';
import type { KnowledgeGraph } from '../graph/types.js';
import type { Building, Voyage, VoyageStep, World } from '../world/types.js';
import type { CaseResult, CaseTruth, Check, ExpectedEdge, ExpectedNode, SuiteFile, SuiteResult, Thresholds, WorldResult, WorldTruth } from './types.js';

const DEFAULT_THRESHOLDS: Thresholds = { nodeRecall: 0.9, edgeRecall: 0.9, falseEdges: 0, evidenceCoverage: 1 };

// ------------------------------------------------------------------ helpers
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9*]/g, '');
const normPath = (p: string) => ('/' + p).replace(/\{[^}]+\}|:[A-Za-z0-9_]+|<[^>]+>|\*\*|\*/g, '*').replace(/\/+/g, '/').replace(/\/$/, '') || '/';
const normFn = (s: string) => s.toLowerCase().replace(/\(\)$/, '').replace(/[^a-z0-9.*]/g, '');
const globRe = (g: string) => new RegExp('^' + normFn(g).replace(/\./g, '\\.').replace(/\*/g, '.*') + '$');
const transportOf = (s: VoyageStep): string | undefined => {
  if (!s.transport) return undefined;
  const p = String(s.transport.protocol ?? '').toUpperCase();
  if (s.transport.type === 'internal' || p === 'INTERNAL') return 'INTERNAL';
  if (p === 'HTTP' || p === 'REST') return 'REST';
  return p || undefined;
};

class WorldIndex {
  buildings: Building[];
  districtName = new Map<string, string>();
  constructor(public world: World, public graph: KnowledgeGraph) {
    this.buildings = world.buildings;
    for (const d of world.districts) this.districtName.set(d.id, d.name);
  }
  building(name: string): Building | undefined {
    const n = norm(name);
    return this.buildings.find((b) => norm(b.nodeId.replace(/^[a-z]+:/, '')) === n || norm(b.rawName) === n || norm(b.name) === n);
  }
  buildingById(id: string): Building | undefined {
    return this.buildings.find((b) => b.id === id);
  }
  district(b: Building): string {
    return this.districtName.get(b.districtId) ?? b.domain ?? '';
  }
}

// ------------------------------------------------------------------ world checks
export function scoreWorld(truth: WorldTruth, ix: WorldIndex): WorldResult {
  const checks: Check[] = [];
  for (const exp of truth.buildings ?? []) {
    const b = ix.building(exp.name);
    if (!b) {
      checks.push({ name: `building ${exp.name} exists`, ok: false, detail: `not found among: ${ix.buildings.map((x) => x.rawName).join(', ')}` });
      continue;
    }
    checks.push({ name: `building ${exp.name} exists`, ok: true });
    if (exp.kind) checks.push({ name: `${exp.name} is a ${exp.kind}`, ok: b.kind === exp.kind, detail: b.kind });
    const d = ix.district(b);
    if (exp.district) checks.push({ name: `${exp.name} lives in ${exp.district}`, ok: norm(d) === norm(exp.district), detail: d });
    if (exp.districtNot) checks.push({ name: `${exp.name} is not in ${exp.districtNot.join('/')}`, ok: !exp.districtNot.some((x) => norm(x) === norm(d)), detail: d });
    if (exp.sameDistrictAs) {
      const o = ix.building(exp.sameDistrictAs);
      checks.push({ name: `${exp.name} shares a district with ${exp.sameDistrictAs}`, ok: !!o && o.districtId === b.districtId, detail: `${d} vs ${o ? ix.district(o) : '?'}` });
    }
    if (exp.entrance) {
      const out = ix.world.roads.filter((r) => r.from === b.id && ix.buildingById(r.to)?.kind !== 'database').length;
      checks.push({ name: `${exp.name} is the entrance (doors + outbound routes)`, ok: b.doors.length > 0 && out >= 2, detail: `${b.doors.length} doors, ${out} outbound routes` });
    }
  }
  for (const n of truth.notBuildings ?? []) checks.push({ name: `${n} is not a building`, ok: !ix.building(n) });
  for (const r of truth.roads ?? []) {
    const a = ix.building(r.from);
    const b = ix.building(r.to);
    const road = a && b ? ix.world.roads.find((x) => x.from === a.id && x.to === b.id) : undefined;
    const protoOk = !r.protocol || !road || (r.protocol === 'REST' ? /REST|HTTP/.test(road.protocol) : road.protocol === r.protocol);
    checks.push({ name: `road ${r.from} → ${r.to}${r.protocol ? ` [${r.protocol}]` : ''}`, ok: !!road && protoOk && (!r.min || road.confidence >= r.min), detail: road ? `${road.protocol} ${Math.round(road.confidence * 100)}%` : 'missing' });
  }
  for (const r of truth.falseRoads ?? []) {
    const a = ix.building(r.from);
    const b = ix.building(r.to);
    const road = a && b ? ix.world.roads.find((x) => x.from === a.id && x.to === b.id) : undefined;
    checks.push({ name: `no road ${r.from} → ${r.to}`, ok: !road, detail: road ? `${road.label} ${Math.round(road.confidence * 100)}%` : undefined });
  }
  return { checks, pass: checks.every((c) => c.ok) };
}

// ------------------------------------------------------------------ case scoring
function stepMatches(ix: WorldIndex, step: VoyageStep, exp: ExpectedNode): boolean {
  const b = ix.buildingById(step.buildingId);
  if (!b || ix.building(exp.building)?.id !== b.id) return false;
  if (exp.function) {
    return globRe(exp.function).test(normFn(step.operation)) && step.kind !== 'db';
  }
  if (exp.table) {
    if (step.kind !== 'db') return false;
    const t = norm(exp.table);
    return step.reads.some((r) => norm(r.table) === t) || step.writes.some((w) => norm(w.table) === t) || norm(step.operation).endsWith(t);
  }
  return true; // building-level node
}

function findVoyage(truth: CaseTruth, world: World, ix: WorldIndex): { voyage?: Voyage; exact: boolean } {
  const b = ix.building(truth.entry.building);
  const want = `${truth.entry.method.toUpperCase()} ${normPath(truth.entry.path)}`;
  const exact = world.voyages.find((v) => v.origin.kind === 'endpoint' && v.origin.buildingId === b?.id && `${v.origin.label.split(' ')[0].toUpperCase()} ${normPath(v.origin.label.split(' ').slice(1).join(' '))}` === want);
  if (exact) return { voyage: exact, exact: true };
  // nearest: the voyage that covers most expected nodes (so progress is visible before the entry is right)
  let best: { v: Voyage; hits: number } | undefined;
  for (const v of world.voyages) {
    const hits = truth.expected.nodes.filter((n) => v.steps.some((s) => stepMatches(ix, s, n))).length;
    if (hits && (!best || hits > best.hits)) best = { v, hits };
  }
  return { voyage: best?.v, exact: false };
}

export function scoreCase(truth: CaseTruth, world: World, ix: WorldIndex, thresholds: Thresholds): CaseResult {
  const t: Thresholds = { ...thresholds, ...(truth.thresholds ?? {}) };
  const { voyage, exact } = findVoyage(truth, world, ix);
  const nodes = truth.expected.nodes;
  const edges = truth.expected.edges;
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const res: CaseResult = {
    id: truth.id,
    name: truth.name,
    difficulty: truth.difficulty ?? 1,
    voyageFound: exact,
    voyageName: voyage?.name,
    nodes: { expected: nodes.length, detected: 0, missing: [] },
    edges: { expected: edges.length, detected: 0, missing: [], false: [] },
    transports: { expected: truth.expected.transports ?? [], missing: [] },
    routePrecision: 0,
    routeRecall: 0,
    nodeRecall: 0,
    evidenceCoverage: 0,
    falseNodes: [],
    extra: [],
    pass: false,
    steps: [],
  };
  if (!voyage) {
    res.nodes.missing = nodes.map((n) => n.id);
    res.edges.missing = edges.map((e) => `${e.from} → ${e.to}`);
    res.transports.missing = res.transports.expected;
    return res;
  }
  const steps = voyage.steps;
  const bname = (s: VoyageStep) => ix.buildingById(s.buildingId)?.rawName ?? s.buildingId;
  res.steps = steps.map((s) => `${s.index}${s.parent !== null ? '←' + s.parent : ''} [${s.kind}] ${bname(s)} :: ${s.operation}${s.transport ? `  via ${s.transport.label}` : ''}  (${Math.round(s.confidence * 100)}%)`);

  // nodes
  const matched = new Map<string, VoyageStep[]>();
  for (const n of nodes) {
    const hits = steps.filter((s) => stepMatches(ix, s, n));
    if (hits.length) matched.set(n.id, hits);
    else res.nodes.missing.push(n.id + (n.function ? ` (${n.function})` : n.table ? ` (${n.table})` : ` (${n.building})`));
  }
  res.nodes.detected = matched.size;
  res.nodeRecall = nodes.length ? matched.size / nodes.length : 1;

  // edges: `to` step's ancestor chain must contain a `from` step; transport must appear on the way
  const ancestors = (s: VoyageStep): VoyageStep[] => {
    const out: VoyageStep[] = [];
    let cur = s;
    while (cur.parent !== null) {
      cur = steps[cur.parent];
      out.push(cur);
    }
    return out;
  };
  const seenTransports = new Set<string>();
  for (const s of steps) {
    const tr = transportOf(s);
    if (tr) seenTransports.add(tr);
  }
  const edgeOk = (e: ExpectedEdge): boolean => {
    const tos = matched.get(e.to) ?? [];
    const froms = matched.get(e.from) ?? [];
    for (const to of tos) {
      const chain = ancestors(to);
      const fromIdx = chain.findIndex((a) => froms.includes(a));
      if (fromIdx < 0) continue;
      const between = [to, ...chain.slice(0, fromIdx)];
      const transports = between.map(transportOf).filter(Boolean) as string[];
      if (e.transport && !transports.includes(e.transport.toUpperCase())) continue;
      if (e.op) {
        const isWrite = to.writes.length > 0;
        const isRead = to.reads.length > 0;
        if (e.op === 'write' && !isWrite) continue;
        if (e.op === 'read' && !isRead) continue;
      }
      return true;
    }
    return false;
  };
  for (const e of edges) {
    if (edgeOk(e)) res.edges.detected++;
    else res.edges.missing.push(`${e.from} → ${e.to}${e.transport ? ` [${e.transport}${e.op ? ' ' + e.op : ''}]` : ''}`);
  }
  // false edges: building-level hops not covered by an expected edge
  const allowedPairs = new Set<string>();
  for (const e of edges) {
    const a = ix.building(nodeById.get(e.from)?.building ?? '');
    const b = ix.building(nodeById.get(e.to)?.building ?? '');
    if (a && b) allowedPairs.add(`${a.id}>${b.id}`);
  }
  for (const s of steps) {
    if (s.parent === null) continue;
    const p = steps[s.parent];
    if (p.buildingId === s.buildingId) continue;
    const key = `${p.buildingId}>${s.buildingId}`;
    if (!allowedPairs.has(key)) {
      const label = `${bname(p)} → ${bname(s)} (${s.transport?.label ?? s.kind})`;
      if (!res.edges.false.includes(label)) res.edges.false.push(label);
    }
  }
  // forbidden nodes
  for (const f of truth.forbidden?.buildings ?? []) {
    const b = ix.building(f);
    if (b && steps.some((s) => s.buildingId === b.id)) res.falseNodes.push(f);
  }
  for (const f of truth.forbidden?.functions ?? []) {
    const re = globRe(f);
    for (const s of steps) if (s.kind !== 'db' && re.test(normFn(s.operation))) res.falseNodes.push(s.operation);
  }
  res.falseNodes = [...new Set(res.falseNodes)];
  if (truth.forbidden?.writes) res.extra.push({ name: 'no DB writes in a read voyage', ok: !steps.some((s) => s.writes.length), detail: steps.filter((s) => s.writes.length).map((s) => s.operation).join(', ') || undefined });

  res.transports.missing = res.transports.expected.filter((x) => !seenTransports.has(x.toUpperCase()));
  const falseCount = res.edges.false.length + res.falseNodes.length;
  res.routeRecall = edges.length ? res.edges.detected / edges.length : 1;
  res.routePrecision = res.edges.detected + falseCount ? res.edges.detected / (res.edges.detected + falseCount) : 1;

  // evidence coverage: matched steps carrying at least one evidence with a source location
  const matchedSteps = [...new Set([...matched.values()].flat())];
  const withEvidence = matchedSteps.filter((s) => s.evidence.some((e) => e.source?.file && e.kind !== 'inferred'));
  res.evidenceCoverage = matchedSteps.length ? withEvidence.length / matchedSteps.length : 0;

  // cargo / journey passport
  const cargo = truth.expected.cargo;
  if (cargo) {
    const fieldByKey = new Map(voyage.fields.map((f) => [norm(f.name), f]));
    if (cargo.input) res.extra.push({ name: `input object ${cargo.input}`, ok: voyage.objects.some((o) => norm(o.name) === norm(cargo.input!)) || steps.some((s) => s.input && norm(s.input) === norm(cargo.input!)), detail: voyage.objects.map((o) => o.name).join(', ') || 'no objects' });
    if (cargo.output) res.extra.push({ name: `output object ${cargo.output}`, ok: voyage.objects.some((o) => norm(o.name) === norm(cargo.output!)) || steps.some((s) => s.output && norm(s.output) === norm(cargo.output!)), detail: voyage.objects.map((o) => o.name).join(', ') || 'no objects' });
    for (const f of cargo.fields ?? []) res.extra.push({ name: `field ${f} travels`, ok: fieldByKey.has(norm(f)), detail: fieldByKey.has(norm(f)) ? fieldByKey.get(norm(f))!.events.map((e) => e.kind + '@' + e.step).join(' ') : `fields: ${voyage.fields.map((x) => x.name).join(', ') || 'none'}` });
    for (const f of cargo.optionalGenerated ?? []) {
      const ff = fieldByKey.get(norm(f));
      if (ff) res.extra.push({ name: `field ${f} is generated, not input`, ok: ff.origin === 'generated', detail: ff.origin });
    }
    if (cargo.createdAt) {
      const ff = fieldByKey.get(norm(cargo.createdAt.field));
      const at = ff?.events.find((e) => e.kind === 'created' || e.kind === 'changed');
      const st = at ? steps[at.step] : undefined;
      const ok = !!st && stepMatches(ix, st, { id: 'x', building: cargo.createdAt.building, function: cargo.createdAt.function });
      res.extra.push({ name: `${cargo.createdAt.field} created at ${cargo.createdAt.function}`, ok, detail: st ? `${st.operation} (${at!.kind})` : ff ? ff.events.map((e) => e.kind + '@' + e.step).join(' ') : 'field not seen' });
    }
    if (cargo.storedAt) {
      const stored = voyage.fields.flatMap((f) => f.events.filter((e) => e.kind === 'stored').map((e) => e.detail ?? ''));
      const cols = cargo.storedAt.columns ?? [];
      const missing = cols.filter((c) => !stored.some((d) => norm(d).endsWith(norm(c))));
      res.extra.push({ name: `stored at ${cargo.storedAt.table}${cols.length ? ` (${cols.join(', ')})` : ''}`, ok: stored.some((d) => norm(d).startsWith(norm(cargo.storedAt!.table))) && missing.length === 0, detail: stored.length ? `stored: ${[...new Set(stored)].join(', ')}${missing.length ? ` · missing ${missing.join(', ')}` : ''}` : 'no stored events' });
    }
  }
  // branches: children fan out from a common `from` step; no `to` is an ancestor of another
  const br = truth.expected.branches;
  if (br) {
    const froms = matched.get(br.from) ?? [];
    const tos = br.to.map((id) => matched.get(id)?.[0]).filter((s): s is VoyageStep => !!s);
    const ok = tos.length === br.to.length && tos.every((s) => ancestors(s).some((a) => froms.includes(a))) && !tos.some((s) => tos.some((o) => o !== s && ancestors(s).includes(o)));
    res.extra.push({ name: `branches from ${br.from} to ${br.to.join(' + ')}`, ok, detail: tos.length < br.to.length ? 'branch target missing' : ok ? 'fan-out' : 'chained instead of forked' });
  }

  res.pass = exact && res.nodeRecall >= t.nodeRecall && res.routeRecall >= t.edgeRecall && falseCount <= t.falseEdges && res.evidenceCoverage >= t.evidenceCoverage && res.transports.missing.length === 0 && res.extra.every((c) => c.ok);
  return res;
}

// ------------------------------------------------------------------ suite
export interface BenchOptions {
  only?: string; // case id filter
  progress?: (m: string) => void;
}

export async function runSuite(suiteDir: string, opts: BenchOptions = {}): Promise<SuiteResult> {
  suiteDir = path.resolve(suiteDir);
  const suite = YAML.parse(fs.readFileSync(path.join(suiteDir, 'suite.yml'), 'utf8')) as SuiteFile;
  const repo = path.resolve(suiteDir, suite.repo);
  if (!fs.existsSync(repo)) throw new Error(`benchmark repo not found: ${repo}${suite.clone ? `\n  clone it: git clone --depth 1 ${suite.clone} ${path.relative(process.cwd(), repo)}` : ''}`);
  const thresholds: Thresholds = { ...DEFAULT_THRESHOLDS, ...(suite.thresholds ?? {}) };
  opts.progress?.(`analyzing ${repo}`);
  const graph = await analyzeRepository(repo, { progress: opts.progress });
  const world = mapWorld(graph);
  const ix = new WorldIndex(world, graph);
  const result: SuiteResult = { suite: suite.name, repo, generatedAt: new Date().toISOString(), cases: [], score: 0, pass: true };
  if (suite.world && !opts.only) {
    const wt = YAML.parse(fs.readFileSync(path.join(suiteDir, suite.world), 'utf8')) as WorldTruth;
    result.world = scoreWorld(wt, ix);
    if (!result.world.pass) result.pass = false;
  }
  for (const f of suite.cases) {
    const truth = YAML.parse(fs.readFileSync(path.join(suiteDir, f), 'utf8')) as CaseTruth;
    if (opts.only && truth.id.toLowerCase() !== opts.only.toLowerCase()) continue;
    const r = scoreCase(truth, world, ix, thresholds);
    result.cases.push(r);
    if (!r.pass) result.pass = false;
  }
  const scores = result.cases.map((c) => (c.routePrecision + c.routeRecall + c.nodeRecall + c.evidenceCoverage) / 4);
  result.score = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  return result;
}

// ------------------------------------------------------------------ report
const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(4);
const bar = (x: number, w = 20) => '█'.repeat(Math.round(x * w)).padEnd(w, '░');

export function renderReport(r: SuiteResult, verbose = false): string {
  const out: string[] = [];
  out.push(`\n🏁  ${r.suite}`);
  out.push(`    ${r.repo}\n`);
  if (r.world) {
    const ok = r.world.checks.filter((c) => c.ok).length;
    out.push(`🌍  World   ${ok}/${r.world.checks.length} checks ${r.world.pass ? '✓' : '✗'}`);
    for (const c of r.world.checks) if (!c.ok || verbose) out.push(`      ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? `  — ${c.detail}` : ''}`);
    out.push('');
  }
  for (const c of r.cases) {
    const stars = '⭐'.repeat(c.difficulty);
    out.push(`${c.pass ? '✅' : '❌'}  ${c.id} — ${c.name} ${stars}${c.voyageFound ? '' : c.voyageName ? `   (entry voyage not found — scored nearest: "${c.voyageName}")` : '   (no voyage found)'}`);
    out.push(`      Detected Nodes    ${c.nodes.detected} / ${c.nodes.expected}`);
    out.push(`      Detected Edges    ${c.edges.detected} / ${c.edges.expected}`);
    out.push(`      Missing Edges     ${c.edges.missing.length}${c.edges.missing.length ? '   ' + c.edges.missing.join(' · ') : ''}`);
    out.push(`      False Edges       ${c.edges.false.length + c.falseNodes.length}${c.edges.false.length ? '   ' + c.edges.false.join(' · ') : ''}${c.falseNodes.length ? '   forbidden: ' + c.falseNodes.join(', ') : ''}`);
    out.push(`      Route Precision   ${pct(c.routePrecision)}`);
    out.push(`      Route Recall      ${pct(c.routeRecall)}`);
    out.push(`      Node Recall       ${pct(c.nodeRecall)}${c.nodes.missing.length ? '   missing: ' + c.nodes.missing.join(', ') : ''}`);
    out.push(`      Evidence Coverage ${pct(c.evidenceCoverage)}`);
    if (c.transports.missing.length) out.push(`      Missing transport ${c.transports.missing.join(', ')}`);
    for (const x of c.extra) out.push(`      ${x.ok ? '✓' : '✗'} ${x.name}${x.detail ? `  — ${x.detail}` : ''}`);
    if (verbose || !c.pass) {
      out.push(`      steps:`);
      for (const s of c.steps) out.push(`        ${s}`);
    }
    out.push('');
  }
  out.push(`${r.suite.replace(/^Code\.Voyage Benchmark — /, '')} Benchmark`);
  out.push(`${bar(r.score)} ${pct(r.score).trim()}   ${r.pass ? 'PASS' : 'FAIL'}\n`);
  return out.join('\n');
}
