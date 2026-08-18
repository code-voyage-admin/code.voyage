/**
 * World Mapping Engine: Software Knowledge Graph -> explorable World.
 * Pure function of the graph; no 3D library involved. The viewer renders the result.
 */
import type { GraphEdge, GraphNode, KnowledgeGraph, Protocol, ServiceKind } from '../graph/types.js';
import type { Building, District, Floor, Hall, Road, RoadType, Room, World, Vec2 } from './types.js';
import { buildVoyages } from '../voyage/voyage-builder.js';

const DISTRICT_COLORS = ['#4f8cff', '#ff9f43', '#2ecc71', '#a55eea', '#f368e0', '#00cec9', '#fdcb6e', '#e17055', '#74b9ff', '#55efc4', '#b2bec3', '#ffeaa7'];

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

class Index {
  nodes = new Map<string, GraphNode>();
  out = new Map<string, GraphEdge[]>();
  in = new Map<string, GraphEdge[]>();
  constructor(public g: KnowledgeGraph) {
    for (const n of g.nodes) this.nodes.set(n.id, n);
    for (const e of g.edges) {
      (this.out.get(e.from) ?? this.out.set(e.from, []).get(e.from)!).push(e);
      (this.in.get(e.to) ?? this.in.set(e.to, []).get(e.to)!).push(e);
    }
  }
  node(id: string) {
    return this.nodes.get(id);
  }
  from(id: string, kind?: GraphEdge['kind']) {
    return (this.out.get(id) ?? []).filter((e) => !kind || e.kind === kind);
  }
  to(id: string, kind?: GraphEdge['kind']) {
    return (this.in.get(id) ?? []).filter((e) => !kind || e.kind === kind);
  }
  children(id: string, kind?: GraphNode['kind']) {
    return this.from(id, 'CONTAINS')
      .map((e) => this.nodes.get(e.to)!)
      .filter((n) => n && (!kind || n.kind === kind));
  }
}

export function protocolToRoad(p: Protocol | undefined): { type: RoadType; underground: boolean } {
  switch (p) {
    case 'GRPC':
      return { type: 'express', underground: false };
    case 'WEBSOCKET':
      return { type: 'energy', underground: false };
    case 'KAFKA':
      return { type: 'railway', underground: false };
    case 'RABBITMQ':
      return { type: 'logistics', underground: false };
    case 'DB':
      return { type: 'pipe', underground: true };
    case 'FILE':
      return { type: 'cargo', underground: false };
    case 'INTERNAL':
      return { type: 'corridor', underground: false };
    case 'EXTERNAL':
      return { type: 'bridge', underground: false };
    default:
      return { type: 'road', underground: false };
  }
}

export function mapWorld(graph: KnowledgeGraph): World {
  const ix = new Index(graph);
  const buildings: Building[] = [];
  const buildingByNode = new Map<string, Building>();

  // ------------------------------------------------------------ buildings
  const buildingNodes = graph.nodes.filter((n) => n.kind === 'service' || n.kind === 'database' || n.kind === 'broker' || n.kind === 'external');
  for (const n of buildingNodes) {
    const b = makeBuilding(ix, n);
    buildings.push(b);
    buildingByNode.set(n.id, b);
  }

  // ------------------------------------------------------------ districts
  const domainNodes = graph.nodes.filter((n) => n.kind === 'domain');
  const districts: District[] = [];
  const districtByBuilding = new Map<string, District>();
  let colorIdx = 0;
  const groups: { node: GraphNode; buildings: Building[] }[] = [];
  for (const d of domainNodes) {
    const bs = ix.children(d.id).map((n) => buildingByNode.get(n.id)).filter((b): b is Building => !!b);
    if (!bs.length) continue;
    groups.push({ node: d, buildings: bs });
  }
  // orphans (buildings without domain)
  const orphan = buildings.filter((b) => !groups.some((g) => g.buildings.includes(b)));
  if (orphan.length) groups.push({ node: { id: 'domain:general', kind: 'domain', name: 'General', displayName: 'General', status: 'ok', tags: [], meta: {} }, buildings: orphan });

  // sort: infrastructure & frontend last-ish, biggest first; outside world separate
  const inside = groups.filter((g) => g.node.name !== 'Outside World');
  const outside = groups.find((g) => g.node.name === 'Outside World');
  inside.sort((a, b) => b.buildings.reduce((s, x) => s + x.size.w * x.size.d, 0) - a.buildings.reduce((s, x) => s + x.size.w * x.size.d, 0));

  const laidOut: { district: District; w: number; d: number }[] = [];
  for (const grp of inside) {
    const dist = layoutDistrict(grp.node, grp.buildings, DISTRICT_COLORS[colorIdx++ % DISTRICT_COLORS.length]);
    laidOut.push({ district: dist, w: dist.rect.w, d: dist.rect.d });
  }
  // shelf packing of districts
  const GAP = 18;
  const totalArea = laidOut.reduce((s, l) => s + (l.w + GAP) * (l.d + GAP), 0);
  const targetWidth = Math.max(60, Math.sqrt(totalArea) * 1.25);
  let cx = 0;
  let cz = 0;
  let rowH = 0;
  let maxX = 0;
  for (const l of laidOut) {
    if (cx > 0 && cx + l.w > targetWidth) {
      cx = 0;
      cz += rowH + GAP;
      rowH = 0;
    }
    moveDistrict(l.district, cx, cz, buildings);
    cx += l.w + GAP;
    rowH = Math.max(rowH, l.d);
    maxX = Math.max(maxX, cx);
  }
  const cityW = Math.max(maxX - GAP, 40);
  const cityD = cz + rowH;
  // center city around origin
  for (const l of laidOut) moveDistrict(l.district, l.district.rect.x - cityW / 2, l.district.rect.z - cityD / 2, buildings);
  for (const l of laidOut) {
    districts.push(l.district);
    for (const id of l.district.buildingIds) districtByBuilding.set(id, l.district);
  }
  // outside world: externals on a ring around the city, each placed towards its callers
  if (outside) {
    const R = Math.hypot(cityW / 2, cityD / 2) + 34;
    const placed: number[] = [];
    const nodeIdOf = new Map(buildings.map((b) => [b.id, b.nodeId]));
    for (const ext of outside.buildings) {
      const callers = graph.edges.filter((e) => e.kind === 'DEPENDS_ON' && e.to === ext.nodeId).map((e) => buildings.find((b) => b.nodeId === e.from)).filter((b): b is Building => !!b);
      let ang = Math.PI / 4;
      if (callers.length) {
        const ax = callers.reduce((s, c) => s + c.position.x, 0) / callers.length;
        const az = callers.reduce((s, c) => s + c.position.z, 0) / callers.length;
        ang = Math.atan2(az, ax);
        if (!Number.isFinite(ang)) ang = Math.PI / 4;
      }
      // avoid stacking: nudge angle until far enough from already placed externals
      let tries = 0;
      while (placed.some((a) => Math.abs(Math.atan2(Math.sin(a - ang), Math.cos(a - ang))) < 0.22) && tries++ < 40) ang += 0.24 * (tries % 2 ? 1 : -1) * Math.ceil(tries / 2);
      placed.push(ang);
      ext.position = { x: round(Math.cos(ang) * R), z: round(Math.sin(ang) * R) };
    }
    void nodeIdOf;
    const dist: District = { id: `district:${outside.node.id}`, nodeId: outside.node.id, name: outside.node.displayName, rect: { x: round(-R - 8), z: round(-R - 8), w: round(2 * R + 16), d: round(2 * R + 16) }, color: '#636e72', buildingIds: outside.buildings.map((b) => b.id), outside: true };
    districts.push(dist);
    for (const id of dist.buildingIds) districtByBuilding.set(id, dist);
  }
  for (const b of buildings) {
    const d = districtByBuilding.get(b.id);
    if (d) b.districtId = d.id;
  }

  // ------------------------------------------------------------ roads
  const roads: Road[] = [];
  const pairIndex = new Map<string, Road>();
  const depEdges = graph.edges.filter((e) => e.kind === 'DEPENDS_ON');
  for (const e of depEdges) {
    const from = buildingByNode.get(e.from);
    const to = buildingByNode.get(e.to);
    if (!from || !to || from === to) continue;
    const { type, underground } = protocolToRoad(e.protocol);
    const key = `${from.id}|${to.id}|${type}`;
    const reverseKey = `${to.id}|${from.id}|${type}`;
    const existing = pairIndex.get(key) ?? (type === 'railway' || type === 'logistics' || type === 'pipe' ? pairIndex.get(reverseKey) : undefined);
    const call = {
      method: e.meta.method,
      endpoint: e.meta.endpoint,
      endpointId: e.meta.endpointId,
      input: e.meta.input,
      output: e.meta.output,
      topic: e.meta.topic,
      role: e.meta.role,
      source: e.meta.source,
      evidence: e.meta.evidence,
      confidence: e.meta.confidence,
      envKey: e.meta.envKey,
      url: e.meta.url,
      tables: e.meta.tables,
      caller: e.meta.caller,
      sdk: e.meta.sdk,
      edgeId: e.id,
    };
    if (existing) {
      (existing.meta.calls as any[]).push(call);
      existing.confidence = Math.max(existing.confidence, e.meta.confidence ?? 0.5);
      if (e.meta.tables) existing.meta.tables = [...new Set([...((existing.meta.tables as string[]) ?? []), ...(e.meta.tables as string[])])];
      continue;
    }
    const road: Road = {
      id: `road:${roads.length + 1}`,
      edgeId: e.id,
      from: from.id,
      to: to.id,
      type,
      protocol: e.protocol ?? 'UNKNOWN',
      points: [from.position, to.position],
      underground,
      label: roadLabel(type, e),
      meta: { calls: [call], tables: e.meta.tables, tech: e.meta.tech, protocol: e.protocol },
      confidence: e.meta.confidence ?? 0.5,
    };
    roads.push(road);
    pairIndex.set(key, road);
  }
  // offset parallel roads between the same pair so they do not overlap
  const byPair = new Map<string, Road[]>();
  for (const r of roads) {
    const k = [r.from, r.to].sort().join('|');
    (byPair.get(k) ?? byPair.set(k, []).get(k)!).push(r);
  }
  for (const rs of byPair.values()) {
    if (rs.length < 2) continue;
    rs.forEach((r, i) => {
      const a = r.points[0];
      const b = r.points[1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const off = (i - (rs.length - 1) / 2) * 1.6;
      r.points = [
        { x: a.x + nx * off, z: a.z + nz * off },
        { x: b.x + nx * off, z: b.z + nz * off },
      ];
    });
  }

  const xs = buildings.map((b) => b.position.x);
  const zs = buildings.map((b) => b.position.z);
  const bounds = {
    minX: Math.min(-30, ...xs) - 30,
    maxX: Math.max(30, ...xs) + 30,
    minZ: Math.min(-30, ...zs) - 30,
    maxZ: Math.max(30, ...zs) + 30,
  };

  const world: World = {
    version: '0.2',
    name: graph.system.name,
    generatedAt: new Date().toISOString(),
    bounds,
    districts,
    buildings,
    roads,
    voyages: [],
    stats: {
      districts: districts.length,
      buildings: buildings.length,
      roads: roads.length,
      isolated: buildings.filter((b) => b.status === 'isolated').length,
      externals: buildings.filter((b) => b.kind === 'external').length,
    },
  };
  world.voyages = buildVoyages(graph, world);
  return world;
}

function roadLabel(type: RoadType, e: GraphEdge): string {
  switch (type) {
    case 'railway':
      return `Kafka${e.meta.topic ? ` · ${e.meta.topic}` : ''}`;
    case 'logistics':
      return `RabbitMQ${e.meta.topic ? ` · ${e.meta.topic}` : ''}`;
    case 'pipe':
      return `DB${e.meta.tech ? ` · ${e.meta.tech}` : ''}`;
    case 'express':
      return 'gRPC';
    case 'energy':
      return 'WebSocket';
    case 'corridor':
      return 'Internal import';
    case 'bridge':
      return 'External API';
    default:
      if (e.meta.method === 'PROXY') return `Proxy ${e.meta.proxyPrefix ?? ''}`.trim();
      return `${e.meta.method ?? 'HTTP'} ${e.meta.endpoint ?? ''}`.trim();
  }
}

// ---------------------------------------------------------------- building
function makeBuilding(ix: Index, n: GraphNode): Building {
  const kind: ServiceKind = n.serviceKind ?? (n.kind === 'database' ? 'database' : n.kind === 'broker' ? 'broker' : n.kind === 'external' ? 'external' : 'backend');
  const summary = (n.meta.summary as Building['summary'] | undefined) ?? { endpoints: 0, objects: 0, dependencies: 0, dependents: 0, tables: 0, documents: 0, modules: 0, classes: 0, functions: 0, loc: 0 };
  summary.loc = (n.meta.loc as number) ?? 0;
  summary.dependencies = new Set(ix.from(n.id, 'DEPENDS_ON').map((e) => e.to)).size;
  summary.dependents = new Set(ix.to(n.id, 'DEPENDS_ON').map((e) => e.from)).size;
  summary.documents = ix.from(n.id, 'DOCUMENTED_BY').length;
  if (n.kind === 'database') summary.tables = ix.from(n.id, 'HAS_TABLE').length;

  const doors = ix.from(n.id, 'HAS_ENDPOINT').map((e) => {
    const ep = ix.node(e.to)!;
    return { id: `door:${ep.id}`, nodeId: ep.id, label: ep.displayName, method: String(ep.meta.method ?? 'ANY'), path: String(ep.meta.path ?? '/'), protocol: String(ep.meta.protocol ?? 'REST') };
  });
  doors.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

  const floors: Floor[] = ix
    .children(n.id, 'module')
    .sort((a, b) => ((b.meta.loc as number) ?? 0) - ((a.meta.loc as number) ?? 0))
    .map((m) => makeFloor(ix, m));

  const halls: Hall[] = ix.from(n.id, 'HAS_TABLE').map((e, i) => {
    const t = ix.node(e.to)!;
    const cols = ix.from(t.id, 'HAS_COLUMN').map((ce) => {
      const c = ix.node(ce.to)!;
      return { id: c.id, name: c.name, type: c.meta.type as string | undefined, pk: c.meta.pk as boolean | undefined, fk: c.meta.fk as string | undefined };
    });
    return { id: `hall:${t.id}`, nodeId: t.id, name: t.name, columns: cols, inferred: t.meta.inferred as boolean | undefined, position: { x: 0, z: 0 } };
  });
  halls.sort((a, b) => a.name.localeCompare(b.name));
  layoutGrid(halls.map((h) => ({ w: 6, d: 4 })), 2).forEach((p, i) => (halls[i].position = p));

  const topics = ix.from(n.id, 'HAS_TOPIC').map((e) => {
    const t = ix.node(e.to)!;
    return { id: `topic:${t.id}`, nodeId: t.id, name: t.name, producers: (t.meta.producerNames as string[]) ?? [], consumers: (t.meta.consumerNames as string[]) ?? [] };
  });

  const blueprints = ix.from(n.id, 'DOCUMENTED_BY').map((e) => {
    const d = ix.node(e.to)!;
    return { id: `bp:${d.id}`, nodeId: d.id, title: d.displayName, type: String(d.meta.type ?? 'other'), path: d.path, url: d.meta.url as string | undefined, excerpt: d.description };
  });
  const order = ['requirement', 'architecture', 'api', 'schema', 'design', 'runbook', 'readme', 'guide', 'other', 'changelog'];
  blueprints.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.title.localeCompare(b.title));

  const cfgEdge = ix.from(n.id, 'HAS_CONFIG')[0];
  const cfg = cfgEdge ? ix.node(cfgEdge.to) : undefined;
  const controlRoom = cfg
    ? { environment: cfg.meta.environment as string | undefined, entries: ((cfg.meta.entries as any[]) ?? []).map((c) => ({ key: c.key, value: c.value, secret: c.secret, source: c.source?.file || undefined })) }
    : undefined;

  const objects = ix.from(n.id, 'HAS_OBJECT').map((e) => {
    const o = ix.node(e.to)!;
    return { id: `obj:${o.id}`, nodeId: o.id, name: o.name, fields: (o.meta.fields as string[]) ?? [], kind: String(o.meta.kind ?? 'object') };
  });
  objects.sort((a, b) => a.name.localeCompare(b.name));

  // ---- size
  const loc = summary.loc;
  let w: number;
  let d: number;
  let h: number;
  switch (kind) {
    case 'database':
      w = d = clamp(5 + Math.sqrt(halls.length) * 0.8, 5, 9);
      h = clamp(3 + halls.length * 0.25, 3, 8);
      break;
    case 'broker':
      w = clamp(9 + topics.length * 0.6, 9, 16);
      d = 6;
      h = 4;
      break;
    case 'external':
      w = d = 4;
      h = 3;
      break;
    case 'frontend':
      w = clamp(6 + Math.sqrt(loc) / 12, 6, 12);
      d = clamp(5 + Math.sqrt(loc) / 14, 5, 10);
      h = clamp(3 + floors.length * 0.6, 3, 7);
      break;
    case 'gateway':
      w = d = clamp(7 + Math.sqrt(loc) / 14, 7, 11);
      h = 6;
      break;
    case 'library':
      w = d = clamp(4 + Math.sqrt(loc) / 14, 4, 8);
      h = clamp(2 + floors.length * 0.6, 2.5, 6);
      break;
    case 'engine':
    case 'worker':
      w = clamp(7 + Math.sqrt(loc) / 10, 7, 14);
      d = clamp(6 + Math.sqrt(loc) / 12, 6, 12);
      h = clamp(3 + floors.length * 0.9, 4, 12);
      break;
    default:
      w = clamp(5 + Math.sqrt(loc) / 10, 5, 12);
      d = clamp(5 + Math.sqrt(loc) / 12, 5, 11);
      h = clamp(3 + floors.length * 1.6 + Math.sqrt(loc) / 25, 4, 28);
  }

  if ((n.meta.style as any)?.height) h = clamp(Number((n.meta.style as any).height), 2, 40);
  return {
    id: `b:${n.id}`,
    nodeId: n.id,
    name: n.displayName,
    rawName: n.name,
    kind,
    districtId: '',
    domain: n.domain,
    position: { x: 0, z: 0 },
    size: { w: round(w), h: round(h), d: round(d) },
    status: n.status,
    tags: n.tags,
    summary,
    doors,
    floors,
    halls,
    topics,
    blueprints,
    controlRoom,
    objects,
    path: n.path,
    description: n.description,
    tech: n.meta.tech as string | undefined,
    languages: n.meta.languages as string[] | undefined,
    inferred: n.meta.inferred as boolean | undefined,
    style: n.meta.style as Building['style'],
  };
}

function makeFloor(ix: Index, m: GraphNode): Floor {
  const rooms: Room[] = ix.children(m.id, 'class').map((c) => {
    const machines = ix.children(c.id, 'function').map((f) => ({ id: `m:${f.id}`, nodeId: f.id, name: f.displayName, file: f.source?.file, line: f.source?.line, endLine: f.source?.endLine }));
    machines.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    const side = clamp(2.5 + Math.ceil(Math.sqrt(machines.length)) * 1.1, 3, 9);
    return {
      id: `r:${c.id}`,
      nodeId: c.id,
      name: c.displayName,
      roomType: (c.meta.roomType as 'class' | 'file') ?? 'class',
      file: c.source?.file,
      line: c.source?.line,
      endLine: c.source?.endLine,
      machines,
      size: { w: round(side), d: round(side) },
      position: { x: 0, z: 0 },
    };
  });
  rooms.sort((a, b) => b.machines.length - a.machines.length || a.name.localeCompare(b.name));
  const positions = layoutGrid(rooms.map((r) => r.size), 2.5);
  positions.forEach((p, i) => (rooms[i].position = p));
  const ext = extent(rooms.map((r) => ({ ...r.size, pos: r.position })));
  return {
    id: `f:${m.id}`,
    nodeId: m.id,
    name: m.displayName,
    path: m.path,
    loc: (m.meta.loc as number) ?? 0,
    rooms,
    size: { w: Math.max(12, round(ext.w + 6)), d: Math.max(12, round(ext.d + 6)) },
  };
}

// ---------------------------------------------------------------- layout helpers
/** Grid layout of rectangles, centered at origin. Returns centers. */
function layoutGrid(sizes: { w: number; d: number }[], gap: number): Vec2[] {
  const n = sizes.length;
  if (!n) return [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.3)));
  const cellW = Math.max(...sizes.map((s) => s.w)) + gap;
  const cellD = Math.max(...sizes.map((s) => s.d)) + gap;
  const rows = Math.ceil(n / cols);
  const totalW = cols * cellW;
  const totalD = rows * cellD;
  return sizes.map((_, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    return { x: round(c * cellW + cellW / 2 - totalW / 2), z: round(r * cellD + cellD / 2 - totalD / 2) };
  });
}
function extent(items: { w: number; d: number; pos: Vec2 }[]) {
  if (!items.length) return { w: 0, d: 0 };
  const minX = Math.min(...items.map((i) => i.pos.x - i.w / 2));
  const maxX = Math.max(...items.map((i) => i.pos.x + i.w / 2));
  const minZ = Math.min(...items.map((i) => i.pos.z - i.d / 2));
  const maxZ = Math.max(...items.map((i) => i.pos.z + i.d / 2));
  return { w: maxX - minX, d: maxZ - minZ };
}

function layoutDistrict(node: GraphNode, bs: Building[], color: string, forcedCols?: number): District {
  // biggest buildings first, then by name for stability
  bs.sort((a, b) => b.size.w * b.size.d - a.size.w * a.size.d || a.name.localeCompare(b.name));
  const GAP = 9;
  const n = bs.length;
  const cols = forcedCols ?? Math.max(1, Math.ceil(Math.sqrt(n * 1.2)));
  const cellW = Math.max(...bs.map((b) => b.size.w)) + GAP;
  const cellD = Math.max(...bs.map((b) => b.size.d)) + GAP;
  const rows = Math.ceil(n / cols);
  const PAD = 6;
  bs.forEach((b, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    b.position = { x: round(PAD + c * cellW + cellW / 2), z: round(PAD + r * cellD + cellD / 2) };
  });
  const w = cols * cellW + PAD * 2;
  const d = rows * cellD + PAD * 2;
  return { id: `district:${node.id}`, nodeId: node.id, name: node.displayName, rect: { x: 0, z: 0, w: round(w), d: round(d) }, color, buildingIds: bs.map((b) => b.id) };
}
function moveDistrict(d: District, x: number, z: number, buildings: Building[]) {
  const dx = x - d.rect.x;
  const dz = z - d.rect.z;
  d.rect.x = round(x);
  d.rect.z = round(z);
  for (const b of buildings) {
    if (d.buildingIds.includes(b.id)) b.position = { x: round(b.position.x + dx), z: round(b.position.z + dz) };
  }
}
function round(v: number) {
  return Math.round(v * 100) / 100;
}
