import type { NodeStatus, Protocol, ServiceKind } from '../graph/types.js';

export interface Vec2 {
  x: number;
  z: number;
}

export interface District {
  id: string;
  nodeId: string;
  name: string;
  rect: { x: number; z: number; w: number; d: number };
  color: string;
  buildingIds: string[];
  outside?: boolean; // "Outside World" — externals
}

export interface Door {
  id: string;
  nodeId: string;
  label: string; // "POST /payments"
  method: string;
  path: string;
  protocol: string;
}

export interface Machine {
  id: string;
  nodeId: string;
  name: string;
  file?: string;
  line?: number;
  endLine?: number;
}
export interface Room {
  id: string;
  nodeId: string;
  name: string;
  roomType: 'class' | 'file';
  file?: string;
  line?: number;
  endLine?: number;
  machines: Machine[];
  size: { w: number; d: number };
  position: Vec2; // within floor
}
export interface Floor {
  id: string;
  nodeId: string;
  name: string;
  path?: string;
  loc: number;
  rooms: Room[];
  size: { w: number; d: number };
}
export interface Hall {
  id: string;
  nodeId: string;
  name: string; // table name
  columns: { id: string; name: string; type?: string; pk?: boolean; fk?: string }[];
  inferred?: boolean;
  position: Vec2;
}
export interface Blueprint {
  id: string;
  nodeId: string;
  title: string;
  type: string;
  path?: string;
  url?: string;
  excerpt?: string;
}
export interface ControlRoomEntry {
  key: string;
  value?: string;
  secret: boolean;
  source?: string;
}

export interface Building {
  id: string;
  nodeId: string;
  name: string; // display name
  rawName: string;
  kind: ServiceKind;
  districtId: string;
  domain?: string;
  position: Vec2; // center
  size: { w: number; h: number; d: number };
  status: NodeStatus;
  tags: string[];
  summary: {
    endpoints: number;
    objects: number;
    dependencies: number;
    dependents: number;
    tables: number;
    documents: number;
    modules: number;
    classes: number;
    functions: number;
    loc: number;
  };
  doors: Door[];
  floors: Floor[];
  halls: Hall[]; // storage facilities
  topics: { id: string; nodeId: string; name: string; producers: string[]; consumers: string[] }[]; // brokers
  blueprints: Blueprint[];
  controlRoom?: { environment?: string; entries: ControlRoomEntry[] };
  objects: { id: string; nodeId: string; name: string; fields: string[]; kind: string }[];
  path?: string;
  description?: string;
  tech?: string;
  languages?: string[];
  inferred?: boolean;
}

export type RoadType = 'road' | 'express' | 'energy' | 'railway' | 'logistics' | 'pipe' | 'cargo' | 'corridor' | 'bridge';

export interface Road {
  id: string;
  edgeId: string;
  from: string; // building id
  to: string; // building id
  type: RoadType;
  protocol: Protocol;
  points: Vec2[];
  underground: boolean;
  label: string;
  meta: Record<string, unknown>;
  confidence: number;
}

export interface World {
  version: '0.1';
  name: string;
  generatedAt: string;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  districts: District[];
  buildings: Building[];
  roads: Road[];
  stats: {
    districts: number;
    buildings: number;
    roads: number;
    isolated: number;
    externals: number;
  };
}
