/**
 * Parsers for non-code inputs: OpenAPI, SQL schema, Prisma schema, env/config files.
 */
import YAML from 'yaml';
import { readText } from './fs.js';

// ---------------------------------------------------------------- OpenAPI
export interface OpenApiEndpoint {
  method: string;
  path: string;
  summary?: string;
  operationId?: string;
  input?: string;
  output?: string;
  auth?: string;
}
export interface OpenApiSchema {
  name: string;
  fields: string[];
  description?: string;
}
export interface OpenApiResult {
  title?: string;
  version?: string;
  description?: string;
  endpoints: OpenApiEndpoint[];
  schemas: OpenApiSchema[];
}

function refName(ref: any): string | undefined {
  if (!ref) return undefined;
  if (typeof ref === 'string') return ref.split('/').pop();
  if (ref.$ref) return String(ref.$ref).split('/').pop();
  if (ref.schema) return refName(ref.schema);
  if (ref.items) return refName(ref.items) ? `${refName(ref.items)}[]` : undefined;
  if (ref.type) return ref.type === 'object' ? undefined : String(ref.type);
  return undefined;
}

export function parseOpenApi(abs: string): OpenApiResult | undefined {
  const text = readText(abs);
  if (!text) return undefined;
  let doc: any;
  try {
    doc = abs.endsWith('.json') ? JSON.parse(text) : YAML.parse(text);
  } catch {
    return undefined;
  }
  if (!doc || typeof doc !== 'object' || (!doc.openapi && !doc.swagger)) return undefined;
  const endpoints: OpenApiEndpoint[] = [];
  const globalSec = Array.isArray(doc.security) ? doc.security.flatMap((s: any) => Object.keys(s)) : [];
  for (const [p, item] of Object.entries<any>(doc.paths ?? {})) {
    if (!item || typeof item !== 'object') continue;
    for (const [m, op] of Object.entries<any>(item)) {
      if (!['get', 'post', 'put', 'patch', 'delete', 'options', 'head'].includes(m) || !op || typeof op !== 'object') continue;
      let input: string | undefined;
      const rb = op.requestBody?.content;
      if (rb) {
        const first = Object.values<any>(rb)[0];
        input = refName(first?.schema);
      } else if (op.parameters?.some((x: any) => x.in === 'body')) {
        input = refName(op.parameters.find((x: any) => x.in === 'body')?.schema);
      }
      let output: string | undefined;
      const resp = op.responses?.['200'] ?? op.responses?.['201'] ?? Object.values<any>(op.responses ?? {})[0];
      if (resp?.content) output = refName(Object.values<any>(resp.content)[0]?.schema);
      else if (resp?.schema) output = refName(resp.schema);
      const sec = Array.isArray(op.security) ? op.security.flatMap((s: any) => Object.keys(s)) : globalSec;
      endpoints.push({ method: m.toUpperCase(), path: p, summary: op.summary ?? op.description, operationId: op.operationId, input, output, auth: sec.length ? sec.join(', ') : undefined });
    }
  }
  const schemas: OpenApiSchema[] = [];
  const defs = doc.components?.schemas ?? doc.definitions ?? {};
  for (const [name, s] of Object.entries<any>(defs)) {
    const fields = s?.properties ? Object.keys(s.properties) : [];
    schemas.push({ name, fields, description: s?.description });
  }
  return { title: doc.info?.title, version: doc.info?.version, description: doc.info?.description, endpoints, schemas };
}

// ---------------------------------------------------------------- SQL schema
export interface TableDef {
  name: string;
  columns: { name: string; type?: string; pk?: boolean; fk?: string }[];
  source: { file: string; line: number };
}

export function parseSqlSchema(rel: string, text: string): TableDef[] {
  const tables: TableDef[] = [];
  const re = /create\s+table\s+(?:if\s+not\s+exists\s+)?([`"\[]?[\w.]+[`"\]]?)\s*\(([\s\S]*?)\)\s*(?:;|$|with|engine|partition|inherits|tablespace)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const name = m[1].replace(/[`"\[\]]/g, '').split('.').pop()!;
    const line = text.slice(0, m.index).split('\n').length;
    const body = m[2];
    const cols: TableDef['columns'] = [];
    // split by commas at depth 0
    let depth = 0;
    let cur = '';
    const parts: string[] = [];
    for (const ch of body) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        parts.push(cur);
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    const pks = new Set<string>();
    const fks = new Map<string, string>();
    for (const part of parts) {
      const p = part.trim();
      if (!p) continue;
      const pk = p.match(/^(?:constraint\s+\w+\s+)?primary\s+key\s*\(([^)]+)\)/i);
      if (pk) {
        for (const c of pk[1].split(',')) pks.add(c.trim().replace(/[`"]/g, ''));
        continue;
      }
      const fk = p.match(/^(?:constraint\s+\w+\s+)?foreign\s+key\s*\(([^)]+)\)\s*references\s+([\w."`]+)/i);
      if (fk) {
        fks.set(fk[1].trim().replace(/[`"]/g, ''), fk[2].replace(/[`"]/g, '').split('.').pop()!);
        continue;
      }
      if (/^(unique|check|index|key|constraint|exclude)\b/i.test(p)) continue;
      const cm = p.match(/^([`"\[]?)(\w+)\1\s+([\w\s()\[\],]+?)(?:\s+(?:not\s+null|null|default|primary|references|unique|check|generated|constraint|collate|auto_increment)|$)/i);
      if (cm) {
        const colName = cm[2];
        const col: TableDef['columns'][number] = { name: colName, type: cm[3].trim().split(/\s+/).slice(0, 2).join(' ') };
        if (/primary\s+key/i.test(p)) col.pk = true;
        const ref = p.match(/references\s+([\w."`]+)/i);
        if (ref) col.fk = ref[1].replace(/[`"]/g, '').split('.').pop();
        cols.push(col);
      }
    }
    for (const c of cols) {
      if (pks.has(c.name)) c.pk = true;
      if (fks.has(c.name)) c.fk = fks.get(c.name);
    }
    tables.push({ name, columns: cols, source: { file: rel, line } });
  }
  return tables;
}

// ---------------------------------------------------------------- Prisma
export function parsePrismaSchema(rel: string, text: string): { tables: TableDef[]; datasource?: string } {
  const tables: TableDef[] = [];
  const re = /model\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const line = text.slice(0, m.index).split('\n').length;
    const cols: TableDef['columns'] = [];
    let mapped: string | undefined;
    for (const raw of m[2].split('\n')) {
      const l = raw.trim();
      if (!l || l.startsWith('//')) continue;
      const mm = l.match(/^@@map\("([^"]+)"\)/);
      if (mm) {
        mapped = mm[1];
        continue;
      }
      if (l.startsWith('@@')) continue;
      const cm = l.match(/^(\w+)\s+([\w\[\]?]+)(.*)$/);
      if (cm) {
        const rest = cm[3];
        cols.push({ name: cm[1], type: cm[2], pk: /@id\b/.test(rest), fk: rest.match(/references:\s*\[(\w+)\]/) ? cm[2].replace(/[\[\]?]/g, '') : undefined });
      }
    }
    tables.push({ name: mapped ?? m[1], columns: cols, source: { file: rel, line } });
  }
  const ds = text.match(/datasource\s+\w+\s*\{[\s\S]*?provider\s*=\s*"(\w+)"/)?.[1];
  return { tables, datasource: ds };
}

// ---------------------------------------------------------------- Env / config
export interface ConfigEntry {
  key: string;
  value?: string;
  secret: boolean;
  source: { file: string; line: number };
}
export const SECRET_RE = /(secret|password|passwd|pwd|token|api[_-]?key|private[_-]?key|credential|auth[_-]?key|access[_-]?key|signing|salt|dsn|connection[_-]?string)/i;

export function parseEnvFile(rel: string, text: string): ConfigEntry[] {
  const out: ConfigEntry[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const l = raw.trim();
    if (!l || l.startsWith('#')) return;
    const m = l.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*[=:]\s*(.*)$/);
    if (!m) return;
    const key = m[1];
    let value: string | undefined = m[2].replace(/^["']|["']$/g, '').trim();
    const secret = SECRET_RE.test(key) || /^(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|amqps?|redis):\/\/[^:@\/]+:[^@\/]+@/.test(value);
    if (secret) value = value ? '••••••••' : undefined;
    out.push({ key, value: value || undefined, secret, source: { file: rel, line: i + 1 } });
  });
  return out;
}

export function parseConfigObject(rel: string, text: string): ConfigEntry[] {
  let doc: any;
  try {
    doc = rel.endsWith('.json') ? JSON.parse(text) : YAML.parse(text);
  } catch {
    return [];
  }
  const out: ConfigEntry[] = [];
  const walk = (obj: any, prefix: string, depth: number) => {
    if (depth > 3 || !obj || typeof obj !== 'object' || out.length > 200) return;
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, key, depth + 1);
      else {
        const secret = SECRET_RE.test(key);
        out.push({ key, value: secret ? '••••••••' : Array.isArray(v) ? `[${v.length} items]` : String(v), secret, source: { file: rel, line: 1 } });
      }
    }
  };
  walk(doc, '', 0);
  return out;
}
