/**
 * Code.Voyage Software Knowledge Graph.
 *
 * The 3D world is only ONE projection of this graph. Every analyzer writes
 * into the graph; the World Mapping Engine reads from it.
 */

export type NodeKind =
  | 'system'
  | 'domain'
  | 'service'
  | 'module' // Floor
  | 'class' // Room
  | 'function' // Machine
  | 'endpoint' // Door
  | 'database' // Storage Facility
  | 'table' // Storage Hall
  | 'column' // Storage Attribute
  | 'broker' // Railway station / Logistics hub
  | 'topic' // Railway line / queue
  | 'external' // Outside world
  | 'document' // Blueprint
  | 'config' // Control room
  | 'object'; // Cargo

/** How a service-level node should look in the world. */
export type ServiceKind =
  | 'backend' // 🏢 office building
  | 'engine' // 🏭 factory (processing engine)
  | 'worker' // 🏭 factory variant (queue consumer)
  | 'frontend' // 🏪 shop
  | 'gateway' // 🏛 gateway
  | 'library' // 🏠 small house (shared code)
  | 'database' // 🛢 storage tank
  | 'broker' // 🚉 train station
  | 'external'; // 🌐 outside world

export type NodeStatus =
  | 'ok'
  | 'isolated'
  | 'deprecated'
  | 'warning'
  | 'error'
  | 'offline'
  | 'development'
  | 'restricted';

export type Protocol =
  | 'REST'
  | 'HTTP'
  | 'GRPC'
  | 'WEBSOCKET'
  | 'KAFKA'
  | 'RABBITMQ'
  | 'DB'
  | 'FILE'
  | 'INTERNAL'
  | 'EXTERNAL'
  | 'UNKNOWN';

export type EdgeKind =
  | 'CONTAINS' // structural hierarchy (system→domain→service→module→class→function)
  | 'HAS_ENDPOINT' // service → endpoint
  | 'HAS_OBJECT' // service → object
  | 'HAS_TABLE' // database → table
  | 'HAS_COLUMN' // table → column
  | 'HAS_CONFIG' // service → config
  | 'HAS_TOPIC' // broker → topic
  | 'DEPENDS_ON' // service → service/database/broker/external (Road)
  | 'PRODUCES' // service → topic
  | 'CONSUMES' // topic → service
  | 'READS_WRITES' // service → table
  | 'DOCUMENTED_BY' // node → document
  | 'IMPORTS' // module → module (internal corridor)
  | 'CALLS' // function → function
  | 'ACCEPTS' // function → object (input)
  | 'RETURNS' // function → object (output)
  | 'STORES_IN'; // object → table

export interface SourceRef {
  file: string; // repo-relative path
  line?: number;
  endLine?: number;
}

export interface GraphNode {
  id: string;
  kind: NodeKind;
  name: string;
  /** Human friendly name, e.g. "Payment Processing" for payment-processing-v2-core */
  displayName: string;
  description?: string;
  /** repo-relative path (dir or file) */
  path?: string;
  source?: SourceRef;
  serviceKind?: ServiceKind;
  domain?: string;
  status: NodeStatus;
  tags: string[];
  meta: Record<string, unknown>;
}

export interface GraphEdge {
  id: string;
  kind: EdgeKind;
  from: string;
  to: string;
  protocol?: Protocol;
  meta: {
    method?: string;
    endpoint?: string;
    input?: string;
    output?: string;
    topic?: string;
    tables?: string[];
    auth?: string;
    source?: SourceRef;
    /** how the edge was detected: ast | regex | compose | env | openapi | manifest */
    evidence?: string;
    confidence?: number; // 0..1
    [k: string]: unknown;
  };
}

export interface KnowledgeGraph {
  version: '0.1';
  system: { id: string; name: string; root: string };
  generatedAt: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: Record<string, number>;
  warnings: string[];
}
