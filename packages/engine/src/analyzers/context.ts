import type { GraphNode } from '../graph/types.js';
import type { FileFacts, EndpointFact, HttpCallFact, MessagingFact } from './facts.js';
import type { ServiceCandidate, InfraCandidate } from './discovery.js';
import type { VoyageConfig } from './config.js';
import type { TableDef } from './spec-parsers.js';

export interface ServiceCtx {
  cand: ServiceCandidate;
  node: GraphNode;
  files: FileFacts[];
  endpoints: (EndpointFact & { nodeId: string; file: string; input?: string; output?: string })[];
  httpCalls: (HttpCallFact & { file: string })[];
  messaging: (MessagingFact & { file: string })[];
  tables: { name: string; op: string; file: string; line: number; /** function node that performs the access (e.g. a synthetic OwnerRepository.findById machine) */ fnId?: string }[];
  envKeys: Set<string>;
  capabilities: Set<string>;
  ports: Set<string>;
  aliases: Set<string>;
  /** module id by file rel path */
  moduleOfFile: Map<string, string>;
  functionIds: Map<string, string[]>; // function name -> node ids
  /** API gateway route table (Spring Cloud Gateway application.yml …) */
  gatewayRoutes?: import('./spring-gateway.js').GatewayRoute[];
  dbTech?: string;
}

export interface InfraCtx {
  cand: InfraCandidate;
  node: GraphNode;
  aliases: Set<string>;
}

export interface AnalysisContext {
  root: string;
  config: VoyageConfig;
  services: ServiceCtx[];
  infra: InfraCtx[];
  schemaTables: { table: TableDef; ownerDir: string; dbHint?: string }[];
  progress: (msg: string) => void;
}
