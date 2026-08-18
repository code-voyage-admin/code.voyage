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
  /**
   * internal function call names, per enclosing function: caller -> callee names.
   * `receiver` is the identifier the call is made on (`ownerRepository.save(...)`), '?' when it is a
   * chained/complex expression, undefined for bare / this. calls; `receiverType` is the declared type
   * of that identifier when the analyzer could see it (field / param / local declaration).
   */
  calls: { caller: string; callee: string; line: number; receiver?: string; receiverType?: string }[];
}

export interface ClassFact {
  name: string;
  line: number;
  endLine: number;
  methods: FunctionFact[];
  decorators: string[];
  extends?: string;
  kind?: 'class' | 'interface' | 'record' | 'enum' | 'struct' | 'trait' | 'object';
  /** declared field name -> type (JVM / C#), used to resolve `field.method()` calls */
  fieldTypes?: Record<string, string>;
  /** Spring Data / JPA style repository: the entity it manages (`interface OwnerRepository extends JpaRepository<Owner, Integer>`) */
  repositoryOf?: string;
  /** persistence table this entity maps to (`@Table(name = "visits")`, `@Entity` -> class name) */
  table?: string;
}
export interface FunctionFact {
  name: string;
  line: number;
  endLine: number;
  exported: boolean;
  params?: string[];
  paramTypes?: string[]; // type annotation text per param (same order as params)
  returnType?: string;
  /** data-flow facts (V0.2): field names written (object literal keys, x.y = ...) and read (x.y) inside the body */
  writes?: string[];
  /** literal values assigned to written fields, e.g. { status: 'AUTHORIZED' } */
  writeValues?: Record<string, string>;
  reads?: string[];
  /** identifiers of data objects mentioned in the body (PascalCase type refs / constructors) */
  objects?: string[];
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
  /** how it was found: ast (default) | config (yaml/properties) */
  evidence?: string;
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
  /** fields assigned by the persistence layer (@GeneratedValue, autoincrement, default now()) — never part of the input */
  generated?: string[];
  /** field -> storage column when it differs from the field name (@Column(name = "visit_date")) */
  columns?: Record<string, string>;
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

/** Field names that are almost never data attributes. */
export const FIELD_STOPLIST = new Set(['length', 'push', 'map', 'filter', 'forEach', 'then', 'catch', 'json', 'log', 'error', 'warn', 'info', 'debug', 'body', 'params', 'query', 'headers', 'env', 'exports', 'default', 'prototype', 'constructor', 'toString', 'send', 'end', 'set', 'get', 'has', 'delete', 'add', 'keys', 'values', 'entries', 'stringify', 'parse', 'text', 'ok', 'rows', 'data', 'value', 'result', 'response', 'request', 'req', 'res', 'ctx', 'next', 'message', 'stack', 'name', 'code', 'type', 'kind', 'apply', 'call', 'bind', 'promise', 'resolve', 'reject', 'now', 'floor', 'round', 'random', 'min', 'max', 'assign', 'freeze', 'from', 'of', 'slice', 'splice', 'concat', 'join', 'split', 'replace', 'trim', 'toLowerCase', 'toUpperCase', 'includes', 'indexOf', 'find', 'some', 'every', 'reduce', 'sort', 'reverse', 'flat', 'flatMap', 'test', 'match', 'exec', 'connect', 'query', 'execute', 'commit', 'rollback', 'release', 'close', 'listen', 'use', 'route', 'router', 'app', 'server', 'client', 'config', 'options', 'opts', 'self', 'this', 'super', 'args', 'kwargs', 'status_code', 'statusCode', 'content', 'toFixed', 'isArray', 'topic', 'topics', 'messages', 'groupId', 'eachMessage', 'eachBatch', 'brokers', 'clientId', 'partition', 'offset', 'key', 'headers', 'exchange', 'routingKey', 'queue', 'durable', 'persistent', 'timeout', 'retries', 'retry', 'baseURL', 'baseUrl', 'url', 'method', 'params', 'auth', 'port', 'host', 'user', 'password', 'database', 'connectionString', 'schema', 'table', 'where', 'orderBy', 'limit', 'select', 'insert', 'update', 'returning', 'transaction', 'sql', 'json', 'session', 'cursor', 'engine', 'model', 'models', 'objects', 'environ', 'class', 'length']);
export function isFieldName(n: string): boolean {
  return /^[a-z_][A-Za-z0-9_]{1,40}$/.test(n) && !FIELD_STOPLIST.has(n) && !/^(is|has|get|set|on|handle|do|make|create|update|delete|find|fetch|load|save|run|start|stop|init|to|from)[A-Z]/.test(n) && !/^_/.test(n);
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
