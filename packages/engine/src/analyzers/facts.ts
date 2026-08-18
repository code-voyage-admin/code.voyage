/** Language-neutral facts extracted from one source file. */
export interface FileFacts {
  file: string; // repo-relative
  lang: string;
  loc: number;
  imports: { spec: string; line: number }[];
  classes: ClassFact[];
  functions: FunctionFact[];
  endpoints: EndpointFact[];
  httpCalls: HttpCallFact[];
  envRefs: { key: string; line: number }[];
  messaging: MessagingFact[];
  tables: { name: string; op: 'read' | 'write' | 'unknown'; line: number }[];
  types: TypeFact[];
  capabilities: Set<'ws' | 'grpc' | 'db' | 'kafka' | 'rabbitmq' | 'nats' | 'sqs' | 'http-client' | 'http-server' | 'graphql'>;
  /** internal function call names, per enclosing function: caller -> callee names */
  calls: { caller: string; callee: string; line: number }[];
}

export interface ClassFact {
  name: string;
  line: number;
  endLine: number;
  methods: FunctionFact[];
  decorators: string[];
  extends?: string;
}
export interface FunctionFact {
  name: string;
  line: number;
  endLine: number;
  exported: boolean;
  params?: string[];
  decorators?: string[];
}
export interface EndpointFact {
  method: string; // GET POST ... or ANY / WS / GRPC / GRAPHQL
  path: string;
  line: number;
  handler?: string;
  protocol?: 'REST' | 'WEBSOCKET' | 'GRPC' | 'GRAPHQL';
}
export interface HttpCallFact {
  method: string;
  url: string; // raw text; ${VAR} placeholders kept as {{VAR}}
  line: number;
  fn?: string;
  protocol?: 'REST' | 'GRPC' | 'WEBSOCKET';
}
export interface MessagingFact {
  system: 'kafka' | 'rabbitmq' | 'nats' | 'sqs';
  op: 'produce' | 'consume';
  topic: string;
  line: number;
  fn?: string;
}
export interface TypeFact {
  name: string;
  line: number;
  endLine: number;
  kind: 'interface' | 'type' | 'class' | 'model' | 'enum';
  fields: string[];
}

export function emptyFacts(file: string, lang: string): FileFacts {
  return {
    file,
    lang,
    loc: 0,
    imports: [],
    classes: [],
    functions: [],
    endpoints: [],
    httpCalls: [],
    envRefs: [],
    messaging: [],
    tables: [],
    types: [],
    capabilities: new Set(),
    calls: [],
  };
}

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all'];

/** Extract table names from a SQL string. */
export function tablesFromSql(sql: string): { name: string; op: 'read' | 'write' }[] {
  const out: { name: string; op: 'read' | 'write' }[] = [];
  const s = sql.replace(/\s+/g, ' ');
  const re = /\b(from|join|into|update|delete\s+from|table(?:\s+if\s+not\s+exists)?)\s+([`"']?)([a-zA-Z_][a-zA-Z0-9_.]*)\2/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const kw = m[1].toLowerCase();
    const name = m[3].split('.').pop()!;
    if (['select', 'values', 'set', 'where', 'and', 'or', 'lateral', 'unnest', 'dual', 'information_schema'].includes(name.toLowerCase())) continue;
    if (name.length < 2) continue;
    out.push({ name, op: kw === 'from' || kw === 'join' ? 'read' : 'write' });
  }
  return out;
}

export function looksLikeSql(s: string): boolean {
  return /\b(select\s+[\w*.,\s()]+?\s+from\s+[`"']?[a-z_][\w.]*|insert\s+into\s+[`"']?[a-z_][\w.]*|update\s+[`"']?[a-z_][\w.]*[`"']?\s+set\s+\w+\s*=|delete\s+from\s+[`"']?[a-z_][\w.]*|create\s+table\s+(?:if\s+not\s+exists\s+)?[`"']?[a-z_])/i.test(s);
}
