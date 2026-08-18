/**
 * Code.Voyage Benchmark — ground-truth schema and scoring result types.
 *
 * A benchmark suite is a directory with a suite.yml, an optional world.yml and one YAML per case.
 * Each case describes a Voyage the engine should reconstruct from a repository, cold (no voyage.yml hints).
 */

export interface SuiteFile {
  name: string;
  repo: string; // relative to the suite dir
  clone?: string;
  world?: string;
  cases: string[];
  thresholds?: Partial<Thresholds>;
}

export interface Thresholds {
  nodeRecall: number;
  edgeRecall: number;
  falseEdges: number;
  evidenceCoverage: number;
}

export interface WorldTruth {
  buildings?: {
    name: string;
    kind?: string;
    district?: string;
    districtNot?: string[];
    sameDistrictAs?: string;
    entrance?: boolean;
  }[];
  notBuildings?: string[];
  roads?: { from: string; to: string; protocol?: string; min?: number }[];
  falseRoads?: { from: string; to: string }[];
}

export interface ExpectedNode {
  id: string;
  building: string;
  function?: string; // Class.method
  table?: string;
}
export interface ExpectedEdge {
  from: string;
  to: string;
  transport?: string; // REST | HTTP | INTERNAL | DB | KAFKA | ...
  op?: 'read' | 'write';
}

export interface CaseTruth {
  id: string;
  name: string;
  difficulty?: number;
  question?: string;
  entry: { building: string; method: string; path: string; browser?: string };
  expected: {
    nodes: ExpectedNode[];
    edges: ExpectedEdge[];
    transports?: string[];
    branches?: { from: string; to: string[] };
    cargo?: {
      input?: string;
      output?: string;
      fields?: string[];
      optionalGenerated?: string[];
      createdAt?: { building: string; function: string; field: string };
      storedAt?: { building: string; table: string; columns?: string[] };
    };
  };
  forbidden?: { functions?: string[]; buildings?: string[]; writes?: boolean };
  thresholds?: Partial<Thresholds>;
}

// ------------------------------------------------------------------ results

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface CaseResult {
  id: string;
  name: string;
  difficulty: number;
  voyageFound: boolean;
  voyageName?: string;
  nodes: { expected: number; detected: number; missing: string[] };
  edges: { expected: number; detected: number; missing: string[]; false: string[] };
  transports: { expected: string[]; missing: string[] };
  routePrecision: number;
  routeRecall: number;
  nodeRecall: number;
  evidenceCoverage: number;
  falseNodes: string[];
  extra: Check[]; // cargo / branches / forbidden writes
  pass: boolean;
  steps: string[]; // rendered voyage steps for the report
}

export interface WorldResult {
  checks: Check[];
  pass: boolean;
}

export interface SuiteResult {
  suite: string;
  repo: string;
  generatedAt: string;
  world?: WorldResult;
  cases: CaseResult[];
  score: number; // 0..1 — mean of case scores (route precision, route recall, node recall, evidence)
  pass: boolean;
}
