import type { Building, District, GraphEdge, GraphNode, KnowledgeGraph, Road, Voyage, World } from './types';

export type SelKind = 'building' | 'road' | 'district' | 'floor' | 'room' | 'machine' | 'door' | 'hall' | 'topic' | 'blueprint' | 'controlroom' | 'object' | 'column' | 'voyage' | 'field';

export interface Layers { services: boolean; apis: boolean; databases: boolean; queues: boolean; externals: boolean; routes: boolean; labels: boolean; classes: boolean; functions: boolean; docs: boolean }
export const DEFAULT_LAYERS: Layers = { services: true, apis: true, databases: true, queues: true, externals: true, routes: true, labels: true, classes: false, functions: false, docs: false };
export interface Selection {
  kind: SelKind;
  id: string; // world-level id (building id, road id, floor id, room id, machine id, door id, hall id, topic id, bp id, obj id) or 'controlroom:<buildingId>'
  buildingId?: string;
}

export type Mode = 'god' | 'walk';

type Listener = () => void;

class Store {
  world?: World;
  graph?: KnowledgeGraph;
  root?: string;
  mode: Mode = 'god';
  selection?: Selection;
  hovered?: Selection;
  /** building currently entered (interior view) */
  inside?: Building;
  interiorFloor = 0;
  /** V0.2 voyage player state */
  voyage?: Voyage;
  voyageStep = -1; // -1 = not started
  playing = false;
  speed = 1;
  follow = true;
  voyageDone = false;
  fieldFocus?: string; // field name highlighted in the passport
  layers: Layers = { ...DEFAULT_LAYERS };
  private listeners = new Map<string, Set<Listener>>();
  private nodeIndex = new Map<string, GraphNode>();
  private edgeIndex = new Map<string, GraphEdge>();

  on(ev: 'world' | 'selection' | 'hover' | 'mode' | 'inside' | 'voyage' | 'layers', fn: Listener) {
    (this.listeners.get(ev) ?? this.listeners.set(ev, new Set()).get(ev)!).add(fn);
    return () => this.listeners.get(ev)?.delete(fn);
  }
  emit(ev: string) {
    this.listeners.get(ev)?.forEach((f) => f());
  }

  setWorld(world: World, graph: KnowledgeGraph, root: string) {
    this.world = world;
    this.graph = graph;
    this.root = root;
    this.nodeIndex.clear();
    this.edgeIndex.clear();
    for (const n of graph.nodes) this.nodeIndex.set(n.id, n);
    for (const e of graph.edges) this.edgeIndex.set(e.id, e);
    this.selection = undefined;
    this.inside = undefined;
    this.voyage = undefined;
    this.voyageStep = -1;
    this.playing = false;
    this.voyageDone = false;
    this.fieldFocus = undefined;
    this.emit('world');
  }
  node(id: string) {
    return this.nodeIndex.get(id);
  }
  edge(id: string) {
    return this.edgeIndex.get(id);
  }
  building(id: string): Building | undefined {
    return this.world?.buildings.find((b) => b.id === id);
  }
  buildingByNode(nodeId: string): Building | undefined {
    return this.world?.buildings.find((b) => b.nodeId === nodeId);
  }
  district(id: string): District | undefined {
    return this.world?.districts.find((d) => d.id === id);
  }
  road(id: string): Road | undefined {
    return this.world?.roads.find((r) => r.id === id);
  }
  roadsOf(buildingId: string): Road[] {
    return this.world?.roads.filter((r) => r.from === buildingId || r.to === buildingId) ?? [];
  }
  select(sel?: Selection) {
    this.selection = sel;
    this.emit('selection');
  }
  hover(sel?: Selection) {
    if (sel?.id === this.hovered?.id && sel?.kind === this.hovered?.kind) return;
    this.hovered = sel;
    this.emit('hover');
  }
  setMode(m: Mode) {
    if (this.mode === m) return;
    this.mode = m;
    this.emit('mode');
  }
  enter(b?: Building, floor = 0) {
    this.inside = b;
    this.interiorFloor = floor;
    this.emit('inside');
  }
  voyageById(id: string): Voyage | undefined {
    return this.world?.voyages.find((v) => v.id === id);
  }
  /** Select a voyage (not started). */
  setVoyage(v?: Voyage) {
    this.voyage = v;
    this.voyageStep = -1;
    this.playing = false;
    this.voyageDone = false;
    this.fieldFocus = undefined;
    this.emit('voyage');
  }
  setVoyageStep(i: number, playing = this.playing) {
    this.voyageStep = i;
    this.playing = playing;
    this.voyageDone = false;
    this.emit('voyage');
  }
  setPlaying(p: boolean) {
    this.playing = p;
    this.emit('voyage');
  }
  setDone() {
    this.playing = false;
    this.voyageDone = true;
    this.emit('voyage');
  }
  layersTouched = false;
  setLayers(l: Partial<Layers>) {
    this.layersTouched = true;
    this.layers = { ...this.layers, ...l };
    this.emit('layers');
  }
  /** Locate an interior element: returns building + floor index */
  locate(kind: SelKind, id: string): { building: Building; floor: number } | undefined {
    if (!this.world) return undefined;
    for (const b of this.world.buildings) {
      if (kind === 'hall' && b.halls.some((h) => h.id === id)) return { building: b, floor: 0 };
      if (kind === 'topic' && b.topics.some((t) => t.id === id)) return { building: b, floor: 0 };
      if (kind === 'blueprint' && b.blueprints.some((x) => x.id === id)) return { building: b, floor: 0 };
      if (kind === 'object' && b.objects.some((x) => x.id === id)) return { building: b, floor: 0 };
      if (kind === 'controlroom' && id === `controlroom:${b.id}`) return { building: b, floor: 0 };
      if (kind === 'column') {
        const h = b.halls.find((h) => h.columns.some((c) => c.id === id));
        if (h) return { building: b, floor: 0 };
      }
      for (let i = 0; i < b.floors.length; i++) {
        const f = b.floors[i];
        if (kind === 'floor' && f.id === id) return { building: b, floor: i };
        for (const r of f.rooms) {
          if (kind === 'room' && r.id === id) return { building: b, floor: i };
          if (kind === 'machine' && r.machines.some((m) => m.id === id)) return { building: b, floor: i };
        }
      }
    }
    return undefined;
  }
}

export const store = new Store();
