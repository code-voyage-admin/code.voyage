/**
 * Regex-based analyzer for languages without a bundled parser (Python, Go, Java/Kotlin, Ruby, PHP, C#, Rust).
 * Deliberately conservative: it only records what it can see literally in the text.
 */
import { countLines } from './fs.js';
import { emptyFacts, isFieldName, looksLikeSql, tablesFromSql, type ClassFact, type EndpointFact, type FileFacts, type FunctionFact } from './facts.js';

const LANG_BY_EXT: Record<string, string> = {
  '.py': 'py', '.go': 'go', '.java': 'java', '.kt': 'kotlin', '.rb': 'ruby', '.php': 'php', '.cs': 'csharp', '.rs': 'rust', '.scala': 'scala',
};

export function langOfExt(ext: string): string | undefined {
  return LANG_BY_EXT[ext];
}

const JVM_KEYWORDS = /^(if|for|while|switch|catch|return|new|else|synchronized|super|this|throw|do|try|case|default|assert|yield|when|is|in|as|not|and|or|typeof|sizeof|await|using|lock|fixed|checked|unchecked|foreach|goto)$/;
const JVM_MODIFIERS = /^(?:(?:public|private|protected|static|final|abstract|synchronized|native|default|strictfp|transient|volatile|async|override|open|suspend|inline|internal|virtual|sealed|partial|unsafe|extern|new|operator|tailrec|infix|fun|def)\s+)*/;
const WRAPPER_TYPES = /^(?:Mono|Flux|Optional|List|Set|Collection|Iterable|ResponseEntity|CompletableFuture|Future|Callable|Supplier|Publisher|Single|Maybe|Observable|Deferred|Task|ActionResult|Result|Either|Try|Page|Slice|Stream|Promise|Array|ArrayList|LinkedList|Sequence|Response|HttpEntity|Uni|Multi)<(.+)>$/;
/** `Mono<Optional<Owner>>` -> `Owner`; `List<Visit>` -> `Visit`; keeps generic simple names, drops package prefixes */
export function unwrapType(t: string | undefined): string | undefined {
  if (!t) return undefined;
  let s = t.trim().replace(/\?$/, '').replace(/^(?:final|val|var)\s+/, '');
  for (let i = 0; i < 6; i++) {
    const m = s.match(WRAPPER_TYPES);
    if (!m) break;
    s = m[1].trim();
  }
  s = s.replace(/^[\w.]*\./, '');
  const g = s.match(/^([A-Za-z_][\w]*)\s*<(.+)>$/);
  if (g && /^(Map|HashMap|Dictionary|Pair|Tuple\d*)$/.test(g[1])) return g[1];
  if (g) return g[1] === 'Array' ? unwrapType(g[2]) : g[1];
  return s.replace(/\[\]$/, '');
}
/** split a parameter list on top-level commas (ignores commas inside <>, () and []) */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '<' || ch === '(' || ch === '[') depth++;
    else if (ch === '>' || ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
/**
 * JVM / C# method header, possibly spanning several lines and with annotated parameters
 * (`public Optional<Owner> findOwner(@PathVariable("ownerId") @Min(1) int ownerId) {`).
 * Returns the parsed header and the index of the line that closes the parameter list.
 */
export function matchBraceMethod(lines: string[], i: number, lang: string, inInterface: boolean): { name: string; params: string[]; paramTypes: string[]; returnType?: string; endIdx: number; opensBody: boolean } | undefined {
  const l = lines[i].trim();
  if (!l || l.startsWith('@') || l.startsWith('//') || l.startsWith('*') || l.startsWith('/*')) return undefined;
  const open = l.indexOf('(');
  if (open <= 0) return undefined;
  const head = l.slice(0, open).trim();
  if (/[=;.:{}!<>]$/.test(head) || /[=]/.test(head)) return undefined; // assignment / chained call / statement
  const nameM = head.match(/([A-Za-z_][\w$]*)$/);
  if (!nameM) return undefined;
  const name = nameM[1];
  let pre = head.slice(0, head.length - name.length).trim();
  if (JVM_KEYWORDS.test(name)) return undefined;
  if (lang === 'kotlin' || lang === 'scala') {
    if (!/\b(fun|def)\s*$/.test(pre) && !/\b(fun|def)\s+[\w.<>]*\s*$/.test(pre)) return undefined;
  } else {
    pre = pre.replace(JVM_MODIFIERS, '');
    if (!pre) return undefined; // constructor or bare call `save(` — Java requires a return type
    if (/^[a-z]/.test(name) === false && !/^[A-Z]/.test(pre)) return undefined;
    if (!/^(?:<[^>]*>\s*)?[A-Za-z_][\w.<>\[\],?\s]*[\w>\]]$/.test(pre)) return undefined; // must look like a type
    if (/^[a-z]/.test(name) === false) return undefined; // constructors / PascalCase are not methods (C# handled loosely)
  }
  // find the matching ')' (may span lines)
  let depth = 0;
  let params = '';
  let endIdx = i;
  let rest = '';
  outer: for (let j = i; j < Math.min(lines.length, i + 20); j++) {
    const s = j === i ? l.slice(open) : lines[j];
    for (let k = 0; k < s.length; k++) {
      const ch = s[k];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          endIdx = j;
          rest = s.slice(k + 1).trim();
          break outer;
        }
      }
      if (!(j === i && k === 0)) params += ch;
    }
    params += ' ';
    if (j === i + 19) return undefined;
  }
  if (depth !== 0) return undefined;
  const opensBody = /^(?:throws\s+[\w.,\s]+)?\s*(?:\{|=|:|$)/.test(rest) && !/^\s*[;]/.test(rest);
  const abstractDecl = /^(?:throws\s+[\w.,\s]+)?\s*;\s*$/.test(rest);
  if (!opensBody && !(abstractDecl && (inInterface || /\babstract\b|\bnative\b/.test(head)))) return undefined;
  if (opensBody && /^\s*=/.test(rest) && lang === 'java') return undefined; // `int x = foo(...)` slipped through
  const parts = splitTopLevel(params.replace(/\s+/g, ' ').trim());
  const names: string[] = [];
  const types: string[] = [];
  for (let p of parts) {
    p = p.replace(/@[\w.]+(?:\([^)]*\))?\s*/g, '').replace(/^\s*(?:final|val|var|out|ref|in|params)\s+/, '').trim();
    if (!p) continue;
    if (lang === 'kotlin' || lang === 'scala') {
      const km = p.match(/^([\w$]+)\s*:\s*(.+?)(?:\s*=.*)?$/);
      if (km) {
        names.push(km[1]);
        types.push(km[2].trim());
      }
    } else {
      const jm = p.match(/^(.+?)\s+([\w$]+)(?:\s*=.*)?$/);
      if (jm) {
        names.push(jm[2]);
        types.push(jm[1].trim());
      }
    }
  }
  let returnType: string | undefined;
  if (lang === 'kotlin' || lang === 'scala') returnType = rest.match(/^:\s*([\w.<>\[\]?, ]+?)\s*(?:\{|=|$)/)?.[1]?.trim();
  else returnType = pre.replace(/^<[^>]*>\s*/, '').trim() || undefined;
  return { name, params: names, paramTypes: types, returnType, endIdx, opensBody };
}

export function analyzeGenericFile(rel: string, text: string, ext: string): FileFacts {
  const lang = LANG_BY_EXT[ext] ?? 'other';
  const facts = emptyFacts(rel, lang);
  facts.loc = countLines(text);
  const lines = text.split(/\r?\n/);
  const constStrings = new Map<string, string>();

  // constants
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(?:(?:const|final|static|val|var|let|public|private)\s+)*(?:String\s+)?([A-Z][A-Z0-9_]{2,})\s*[:=]\s*["'`]([^"'`]+)["'`]/);
    if (m) constStrings.set(m[1], m[2]);
  }
  const resolve = (s: string) => {
    if (!s) return s;
    let out = s;
    // f-strings / format placeholders
    out = out.replace(/\{([A-Za-z_][A-Za-z0-9_.]*)\}/g, (_, v) => `{{${v}}}`);
    out = out.replace(/\$\{?([A-Za-z_][A-Za-z0-9_.]*)\}?/g, (_, v) => `{{${v}}}`);
    out = out.replace(/%s|%d|%v/g, '{{param}}');
    for (const [k, v] of constStrings) out = out.replace(`{{${k}}}`, v);
    return out;
  };

  let currentFn: string | undefined;
  let currentFnFact: FunctionFact | undefined;
  let currentClass: { name: string; line: number; methods: FunctionFact[]; decorators: string[]; indent: number; fact: ClassFact } | undefined;
  let classPrefix = '';
  let pendingDecorators: string[] = [];
  /** annotations seen since the last field/method (JVM): @Id @GeneratedValue @Column(name=...) */
  let pendingFieldDecorators: string[] = [];
  /** JVM / C#: brace depth inside the current method body (0 = not inside a method) */
  let fnDepth = 0;
  /** local variable declarations of the current method: name -> type */
  let locals = new Map<string, string>();
  const braceLang = lang === 'java' || lang === 'kotlin' || lang === 'scala' || lang === 'csharp';
  const jvmLang = lang === 'java' || lang === 'kotlin' || lang === 'scala';
  // JVM: field initialisers holding URLs / paths (private String hostname = "http://visits-service/";)
  if (jvmLang || lang === 'csharp') {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s*(?:(?:private|protected|public|final|static|readonly|const|val|var)\s+)*(?:String|string|val|var)\s+([a-z][A-Za-z0-9_]*)\s*=\s*"([^"]+)"/);
      if (m && /^(?:https?:\/\/|lb:\/\/|\/)/.test(m[2])) constStrings.set(m[1], m[2]);
    }
  }
  const receiverType = (recv: string | undefined): string | undefined => {
    if (!recv || recv === 'this' || recv === 'self' || recv === '?') return undefined;
    if (locals.has(recv)) return locals.get(recv);
    if (currentFnFact?.params && currentFnFact.paramTypes) {
      const i = currentFnFact.params.indexOf(recv);
      if (i >= 0 && currentFnFact.paramTypes[i]) return currentFnFact.paramTypes[i];
    }
    return currentClass?.fact.fieldTypes?.[recv];
  };

  const pendingEps: EndpointFact[] = []; // decorator-declared endpoints waiting for the function that follows
  const pushEndpoint = (method: string, path: string, line: number, protocol: 'REST' | 'WEBSOCKET' | 'GRPC' = 'REST', fromDecorator = true) => {
    const p = ('/' + [classPrefix, path.replace(/\$\{?([A-Za-z_][A-Za-z0-9_.]*)\}?/g, '{{$1}}')].join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1'); // keep {param} templates as-is
    const ep: EndpointFact = { method, path: p, line, handler: currentClass ? `${currentClass.name}.${currentFn ?? ''}` : currentFn, protocol };
    facts.endpoints.push(ep);
    if (fromDecorator) pendingEps.push(ep);
    facts.capabilities.add('http-server');
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const l = raw.trim();
    const ln = i + 1;
    if (!l || l.startsWith('//') || l.startsWith('#') && lang !== 'py') {
      // python comments start with # too, but decorators also start with @, handled below
      if (!(lang === 'py' && l.startsWith('#'))) {
        if (l.startsWith('//')) continue;
      }
    }

    // ---- imports
    let m: RegExpMatchArray | null;
    if (lang === 'py' && (m = l.match(/^(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/))) facts.imports.push({ spec: m[1] ?? m[2], line: ln });
    else if (lang === 'go' && (m = l.match(/^\s*(?:import\s+)?(?:\w+\s+)?"([^"]+)"\s*$/))) facts.imports.push({ spec: m[1], line: ln });
    else if ((lang === 'java' || lang === 'kotlin' || lang === 'scala') && (m = l.match(/^import\s+(?:static\s+)?([\w.*]+)/))) facts.imports.push({ spec: m[1], line: ln });
    else if (lang === 'ruby' && (m = l.match(/^require(?:_relative)?\s+["']([^"']+)["']/))) facts.imports.push({ spec: m[1], line: ln });
    else if (lang === 'php' && (m = l.match(/^use\s+([\w\\]+)/))) facts.imports.push({ spec: m[1], line: ln });
    else if (lang === 'csharp' && (m = l.match(/^using\s+([\w.]+);/))) facts.imports.push({ spec: m[1], line: ln });
    else if (lang === 'rust' && (m = l.match(/^use\s+([\w:]+)/))) facts.imports.push({ spec: m[1], line: ln });

    // ---- decorators / annotations (collected for the next def)
    if (l.startsWith('@')) {
      pendingDecorators.push(l);
      pendingFieldDecorators.push(l);
      // Python route decorators
      if ((m = l.match(/^@(?:\w+\.)?(?:route|api_route)\(\s*["']([^"']+)["'](?:.*methods\s*=\s*\[([^\]]*)\])?/))) {
        const methods = m[2] ? m[2].replace(/["'\s]/g, '').split(',').filter(Boolean) : ['GET'];
        for (const mm of methods) pushEndpoint(mm.toUpperCase(), m[1], ln);
      } else if ((m = l.match(/^@(?:\w+\.)?(get|post|put|patch|delete|options|head|websocket)\(\s*["']([^"']+)["']/i))) {
        pushEndpoint(m[1].toUpperCase() === 'WEBSOCKET' ? 'WS' : m[1].toUpperCase(), m[2], ln, m[1].toLowerCase() === 'websocket' ? 'WEBSOCKET' : 'REST');
      } else if ((m = l.match(/^@(Get|Post|Put|Patch|Delete|Request)Mapping\s*(?:\(\s*(?:value\s*=\s*|path\s*=\s*)?(?:\{\s*)?["']([^"']*)["'])?/))) {
        // Spring; class-level RequestMapping is captured as prefix when a class follows
        const rm = l.match(/method\s*=\s*(?:\{\s*)?RequestMethod\.(\w+)/);
        const method = m[1] === 'Request' ? (rm ? rm[1].toUpperCase() : 'ANY') : m[1].toUpperCase();
        const nextIsClass = lines.slice(i + 1, i + 6).some((x) => /\b(class|interface|record)\s+\w+/.test(x)) && !lines.slice(i + 1, i + 6).some((x) => /^\s*(public|private|protected)?\s*[\w<>\[\],?]+\s+\w+\s*\(/.test(x) && !/class|interface/.test(x));
        if (m[1] === 'Request' && nextIsClass) classPrefix = m[2] ?? '';
        else pushEndpoint(method, m[2] ?? '', ln);
      } else if ((m = l.match(/^@(?:app|router)\.(?:on_event|middleware)/))) {
        /* ignore */
      } else if ((m = l.match(/^@KafkaListener\s*\(.*topics?\s*=\s*\{?\s*["']([^"']+)["']/))) {
        facts.messaging.push({ system: 'kafka', op: 'consume', topic: resolve(m[1]), line: ln, fn: currentFn });
        facts.capabilities.add('kafka');
      } else if ((m = l.match(/^@RabbitListener\s*\(.*queues?\s*=\s*\{?\s*["']([^"']+)["']/))) {
        facts.messaging.push({ system: 'rabbitmq', op: 'consume', topic: resolve(m[1]), line: ln, fn: currentFn });
        facts.capabilities.add('rabbitmq');
      } else if ((m = l.match(/^@(?:Table|Entity)\s*\(\s*(?:name\s*=\s*)?["']([^"']+)["']/))) {
        facts.tables.push({ name: m[1], op: 'unknown', line: ln });
        facts.capabilities.add('db');
      } else if ((m = l.match(/^@RestController|^@Controller/))) {
        facts.capabilities.add('http-server');
      } else if ((m = l.match(/^@FeignClient\s*\(\s*(?:name\s*=\s*|value\s*=\s*)?["']([^"']+)["']/))) {
        facts.httpCalls.push({ method: 'ANY', url: `http://${m[1]}`, line: ln, fn: currentFn });
        facts.capabilities.add('http-client');
      }
      continue;
    }

    // ---- class
    if ((m = l.match(/^(?:export\s+|public\s+|abstract\s+|final\s+|data\s+|open\s+|sealed\s+|internal\s+|static\s+|private\s+|protected\s+)*(class|struct|interface|trait|record|enum|object)\s+([A-Za-z_][A-Za-z0-9_]*)/)) && !/^\s*(?:return|new)\b/.test(l)) {
      const name = m[2];
      const kind = m[1] as ClassFact['kind'];
      const indent = raw.search(/\S/);
      const ext = l.match(/(?:extends|:|<)\s*([A-Za-z_][A-Za-z0-9_.]*)/)?.[1];
      const cf: ClassFact = { name, line: ln, endLine: ln, methods: [], decorators: pendingDecorators, extends: ext, kind, fieldTypes: {} };
      // Spring Data style repository → entity
      const repo = l.match(/(?:extends|:)\s*(?:[\w.]*(?:Jpa|Crud|ListCrud|Paging(?:AndSorting)?|Mongo|Reactive\w*|R2dbc|Elasticsearch|Cassandra|Neo4j|Couchbase|Redis|Query|Simple)Repository|JpaSpecificationExecutor)\s*<\s*(\w+)/);
      if (repo) cf.repositoryOf = repo[1];
      else if (pendingDecorators.some((d) => /^@Repository\b/.test(d))) cf.repositoryOf = '?';
      const tbl = pendingDecorators.map((d) => d.match(/^@Table\s*\(\s*(?:name\s*=\s*)?["']([^"']+)["']/)?.[1]).find(Boolean);
      if (tbl) cf.table = tbl;
      else if (pendingDecorators.some((d) => /^@(Entity|Document)\b/.test(d))) cf.table = name;
      currentClass = { name, line: ln, methods: cf.methods, decorators: pendingDecorators, indent, fact: cf };
      facts.classes.push(cf);
      fnDepth = 0;
      currentFnFact = undefined;
      const isModel = pendingDecorators.some((d) => /@(Entity|Table|Document|dataclass|Model)/.test(d)) || /Entity$|Model$|Schema$|Dto$|DTO$|Request$|Response$|Event$/.test(name) || /\((?:db\.Model|Base|BaseModel|models\.Model|SQLModel)\)/.test(l) || (lang === 'go' && /struct/.test(l));
      if (isModel) {
        facts.types.push({ name, line: ln, endLine: ln, kind: /Entity|Model/.test(name) || pendingDecorators.some((d) => /@(Entity|Table)/.test(d)) ? 'model' : 'class', fields: [] });
        if (pendingDecorators.some((d) => /@(Entity|Table)/.test(d)) || /\((?:db\.Model|models\.Model|Base|SQLModel)\)/.test(l)) facts.capabilities.add('db');
      }
      pendingDecorators = [];
      currentFn = undefined;
      continue;
    }
    // python __tablename__
    if (lang === 'py' && (m = l.match(/__tablename__\s*=\s*["']([^"']+)["']/))) {
      facts.tables.push({ name: m[1], op: 'unknown', line: ln });
      facts.capabilities.add('db');
    }
    // go struct fields / py class fields
    if (currentClass && facts.types.length && facts.types[facts.types.length - 1].name === currentClass.name) {
      const t = facts.types[facts.types.length - 1];
      let fm: RegExpMatchArray | null = null;
      if (lang === 'go') fm = l.match(/^([A-Z][A-Za-z0-9_]*)\s+[\w\[\]\*.]+/);
      else if (lang === 'py') fm = raw.match(/^\s{4}([a-z_][a-z0-9_]*)\s*(?::|=\s*(?:Column|Field|models\.|db\.))/);
      else if (lang === 'java' || lang === 'kotlin' || lang === 'csharp') fm = l.match(/^(?:private|public|protected|val|var)\s+(?:[\w<>\[\],?]+\s+)?([a-z][A-Za-z0-9_]*)\s*[;=:{]/);
      if (fm && !/^(return|if|for|while|def|func|self)$/.test(fm[1])) {
        t.fields.push(fm[1]);
        t.endLine = ln;
        // JPA-style column metadata carried by the annotations right above the field
        if (pendingFieldDecorators.some((d) => /^@GeneratedValue\b|^@CreationTimestamp\b|^@UpdateTimestamp\b|^@CreatedDate\b|^@LastModifiedDate\b|^@Version\b/.test(d))) (t.generated ??= []).push(fm[1]);
        const col = pendingFieldDecorators.map((d) => d.match(/^@(?:Column|JoinColumn)\s*\(\s*(?:.*?\bname\s*=\s*)["']([^"']+)["']/)?.[1]).find(Boolean);
        if (col && col !== fm[1]) (t.columns ??= {})[fm[1]] = col;
      }
      pendingFieldDecorators = [];
    }

    // ---- JVM / C#: class fields (name -> type) declared outside method bodies
    if (braceLang && currentClass && fnDepth === 0 && (m = l.match(/^(?:(?:private|protected|public|final|static|transient|volatile|readonly|lateinit|val|var|internal)\s+)*((?:[A-Z][\w.]*|int|long|double|float|boolean|short|byte|char|string|bool|decimal)(?:<[^;=]*>)?(?:\[\])?)\s+([a-z][A-Za-z0-9_]*)\s*(?:[;=]|$)/))) {
      currentClass.fact.fieldTypes![m[2]] = m[1].replace(/<.*$/, '').replace(/\[\]$/, '');
    }

    // ---- function
    let fname: string | undefined;
    let params: string[] | undefined;
    let paramTypes: string[] | undefined;
    let returnType: string | undefined;
    let headerEnd = i;
    if (lang === 'py' && (m = l.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/))) { fname = m[1]; params = m[2].split(',').map((p) => p.trim().split(/[:=]/)[0]).filter((p) => p && p !== 'self' && p !== 'cls'); }
    else if (lang === 'go' && (m = l.match(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/))) { fname = m[1]; params = m[2].split(',').map((p) => p.trim().split(/\s+/)[0]).filter(Boolean); }
    else if (braceLang && fnDepth === 0) {
      const bm = matchBraceMethod(lines, i, lang, currentClass?.fact.kind === 'interface');
      if (bm) {
        fname = bm.name;
        params = bm.params;
        paramTypes = bm.paramTypes;
        returnType = bm.returnType;
        headerEnd = bm.endIdx;
      }
    }
    else if (lang === 'ruby' && (m = l.match(/^def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_?!]*)/))) fname = m[1];
    else if (lang === 'php' && (m = l.match(/function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/))) fname = m[1];
    else if (lang === 'rust' && (m = l.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/))) fname = m[1];
    if (fname) {
      for (const ep of pendingEps) ep.handler = currentClass ? `${currentClass.name}.${fname}` : fname;
      pendingEps.length = 0;
      const indent = raw.search(/\S/);
      const f: FunctionFact = { name: fname, line: ln, endLine: ln, exported: !/^_/.test(fname), params, paramTypes, returnType: unwrapType(returnType) ?? returnType, decorators: pendingDecorators };
      if (braceLang) {
        currentFnFact = f;
        locals = new Map();
        // brace depth from the header line(s) after the parameter list
        const tail = lines.slice(i, headerEnd + 1).join('\n');
        const afterParams = tail.slice(tail.lastIndexOf(')') + 1);
        fnDepth = Math.max(0, (afterParams.match(/\{/g) ?? []).length - (afterParams.match(/\}/g) ?? []).length); // 0 = abstract decl / expression body
        if (headerEnd > i) {
          f.endLine = headerEnd + 1;
          for (let j = i + 1; j <= headerEnd; j++) lines[j] = ''; // consumed by the header: do not re-scan
        }
      }
      if (currentClass && indent > currentClass.indent && (lang === 'py' || lang === 'ruby' || lang === 'java' || lang === 'kotlin' || lang === 'csharp' || lang === 'php' || lang === 'scala')) currentClass.methods.push(f);
      else if (lang === 'go' && /^func\s+\(/.test(l)) {
        const recv = l.match(/^func\s+\(\s*\w*\s*\*?(\w+)\)/)?.[1];
        const cls = facts.classes.find((c) => c.name === recv);
        if (cls) cls.methods.push(f);
        else facts.functions.push(f);
      } else facts.functions.push(f);
      currentFn = fname;
      // Go endpoints on handlers: r.GET("/x", h) is elsewhere; here nothing
      pendingDecorators = [];
      // fix end lines heuristically for python: set later when next def found
    }
    // update endLine for last function/class in python style (best-effort)
    if (lang === 'py' && currentClass && raw.search(/\S/) <= currentClass.indent && !/^\s*$/.test(raw) && !l.startsWith('def') && !l.startsWith('class') && !l.startsWith('@')) {
      const c = facts.classes.find((c) => c.name === currentClass!.name);
      if (c && c.endLine === c.line) c.endLine = ln - 1;
    }
    for (const c of facts.classes) if (c.line <= ln) c.endLine = Math.max(c.endLine, currentClass && c.name === currentClass.name ? ln : c.endLine);
    if (braceLang && currentFnFact) currentFnFact.endLine = ln; // exact: overloads / same-named methods must not extend each other
    else {
      for (const f of facts.functions) if (currentFn === f.name) f.endLine = ln;
      if (currentClass) for (const f of currentClass.methods) if (currentFn === f.name) f.endLine = ln;
    }
    // JVM / C#: close the method when its braces balance; record typed locals inside the body
    if (braceLang && currentFnFact && fnDepth > 0 && !(fname && ln === currentFnFact.line)) {
      const code = l.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
      fnDepth += (code.match(/\{/g) ?? []).length - (code.match(/\}/g) ?? []).length;
      if (fnDepth <= 0) {
        currentFnFact.endLine = ln;
        currentFn = undefined;
        currentFnFact = undefined;
        fnDepth = 0;
        locals = new Map();
      }
    }
    if (braceLang && currentFnFact && (m = l.match(/^(?:final\s+|val\s+|var\s+)?([A-Z][\w.]*)(?:<[^>]*>)?(?:\[\])?\s+([a-z][A-Za-z0-9_]*)\s*[=:;]/))) locals.set(m[2], m[1].replace(/^[\w.]*\./, ''));
    if ((lang === 'kotlin' || lang === 'scala') && currentFnFact && (m = l.match(/^(?:val|var)\s+([a-z][A-Za-z0-9_]*)\s*:\s*([A-Z][\w.]*)/))) locals.set(m[1], m[2]);

    // ---- endpoints in code (Go / Java functional / Ruby / PHP)
    if (lang === 'go') {
      if ((m = l.match(/\.(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|Handle|HandleFunc|Get|Post|Put|Patch|Delete|Any|Route)\(\s*"([^"]+)"/))) {
        const method = /^(Handle|HandleFunc|Any|Route)$/.test(m[1]) ? 'ANY' : m[1].toUpperCase();
        if (m[2].startsWith('/')) pushEndpoint(method, m[2], ln, 'REST', false);
      } else if ((m = l.match(/http\.HandleFunc\(\s*"([^"]+)"/))) pushEndpoint('ANY', m[1], ln, 'REST', false);
      else if ((m = l.match(/\.(Group|PathPrefix)\(\s*"([^"]+)"/))) classPrefix = m[2];
      if (/grpc\.NewServer|RegisterServer|Register\w+Server\(/.test(l)) facts.capabilities.add('grpc');
      if (/upgrader\.Upgrade|websocket\./.test(l)) facts.capabilities.add('ws');
    }
    if (lang === 'ruby' && (m = l.match(/^(get|post|put|patch|delete)\s+["']([^"']+)["']/))) pushEndpoint(m[1].toUpperCase(), m[2], ln, 'REST', false);
    if (lang === 'php' && (m = l.match(/Route::(get|post|put|patch|delete|any)\(\s*["']([^"']+)["']/))) pushEndpoint(m[1].toUpperCase(), m[2], ln, 'REST', false);
    if (lang === 'csharp' && (m = l.match(/\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]/))) pushEndpoint(m[1].toUpperCase(), m[2] ?? '', ln);
    if (lang === 'csharp' && (m = l.match(/\[Route\(\s*"([^"]+)"\s*\)\]/))) classPrefix = m[1].replace('[controller]', currentClass?.name.replace(/Controller$/, '').toLowerCase() ?? '');
    if (lang === 'rust' && (m = l.match(/#\[(get|post|put|patch|delete)\(\s*"([^"]+)"/))) pushEndpoint(m[1].toUpperCase(), m[2], ln);
    if (lang === 'rust' && (m = l.match(/\.route\(\s*"([^"]+)"\s*,\s*(get|post|put|patch|delete)\(/))) pushEndpoint(m[2].toUpperCase(), m[1], ln);
    if (lang === 'py' && (m = l.match(/add_api_route\(\s*["']([^"']+)["'].*methods\s*=\s*\[([^\]]*)\]/))) for (const mm of m[2].replace(/["'\s]/g, '').split(',')) pushEndpoint(mm.toUpperCase(), m[1], ln, 'REST', false);
    if (lang === 'py' && (m = l.match(/(?:APIRouter|Blueprint)\(.*(?:prefix|url_prefix)\s*=\s*["']([^"']+)["']/))) classPrefix = m[1];
    if (lang === 'py' && (m = l.match(/(?:path|re_path|url)\(\s*r?["']([^"']+)["']/)) && /urlpatterns|path\(/.test(l)) pushEndpoint('ANY', '/' + m[1].replace(/^\^|\$$/g, ''), ln, 'REST', false);

    // ---- http client calls
    if ((m = l.match(/\b(?:requests|httpx|client|session|http|self\.client|self\.http|resty|restTemplate|webClient|HttpClient|Http)\.(get|post|put|patch|delete|GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete|getForObject|postForObject|getForEntity|postForEntity|exchange|R\(\)\.[A-Za-z]+)\(\s*(?:url\s*=\s*)?(f?["'`])([^"'`]+)["'`]/))) {
      const method = m[1].replace(/For\w+$/, '').replace(/^R\(\)\./, '').toUpperCase();
      facts.httpCalls.push({ method: /^(GET|POST|PUT|PATCH|DELETE)$/.test(method) ? method : 'GET', url: resolve(m[3]), line: ln, fn: currentFn });
      facts.capabilities.add('http-client');
    } else if (lang === 'go' && (m = l.match(/http\.(Get|Post|PostForm|Head)\(\s*(?:fmt\.Sprintf\()?\s*"([^"]+)"/))) {
      facts.httpCalls.push({ method: m[1].toUpperCase().replace('POSTFORM', 'POST'), url: resolve(m[2]), line: ln, fn: currentFn });
      facts.capabilities.add('http-client');
    } else if (lang === 'go' && (m = l.match(/http\.NewRequest(?:WithContext)?\(\s*(?:ctx\s*,\s*)?(?:http\.Method(\w+)|"(\w+)")\s*,\s*(?:fmt\.Sprintf\()?\s*"([^"]+)"/))) {
      facts.httpCalls.push({ method: (m[1] ?? m[2]).toUpperCase(), url: resolve(m[3]), line: ln, fn: currentFn });
      facts.capabilities.add('http-client');
    } else if ((m = l.match(/\.(?:uri|baseUrl|url)\(\s*(f?["'`])((?:https?|lb):\/\/[^"'`]+|\{\{[^"'`]+)["'`]/)) || (m = l.match(/\.(?:uri|baseUrl|url)\(\s*([a-z][A-Za-z0-9_]*)\s*\+\s*(["'`])([^"'`]+)["'`]/))) {
      // Spring WebClient / RestClient fluent style: .uri("http://customers-service/owners/{id}") or .uri(hostname + "pets/visits")
      const url = m.length > 3 && m[3] !== undefined && constStrings.has(m[1]) ? constStrings.get(m[1])!.replace(/\/$/, '') + '/' + m[3].replace(/^\//, '') : m.length > 3 && m[3] !== undefined ? `{{${m[1]}}}/${m[3].replace(/^\//, '')}` : m[2];
      // HTTP verb: `.get()` / `.post()` / `.method(HttpMethod.PUT)` on this or the previous few lines
      const ctxText = lines.slice(Math.max(0, i - 4), i + 1).join(' ');
      const verb = ctxText.match(/\.(get|post|put|patch|delete|head)\s*\(\s*\)(?![^]*\.(?:get|post|put|patch|delete)\s*\(\s*\))/i)?.[1] ?? ctxText.match(/\.method\(\s*HttpMethod\.(\w+)/)?.[1];
      const u = url.replace(/^lb:\/\//, 'http://');
      facts.httpCalls.push({ method: verb ? verb.toUpperCase() : 'GET', url: jvmLang ? u : resolve(u), line: ln, fn: currentFn }); // JVM keeps {var} URI templates
      facts.capabilities.add('http-client');
    } else if ((m = l.match(/\b(?:urlopen|fetch|HttpRequest\.newBuilder\(\)\.uri|URI\.create|WebClient\.create|RestClient\.create)\(\s*(f?["'`])([^"'`]+)["'`]/))) {
      facts.httpCalls.push({ method: 'GET', url: resolve(m[2]), line: ln, fn: currentFn });
      facts.capabilities.add('http-client');
    } else if ((m = l.match(/(?:base_url|BASE_URL|baseUrl|baseURL|Endpoint|endpoint|url|URL)\s*[:=]\s*(f?["'`])((?:https?:\/\/|\{\{)[^"'`]+)["'`]/))) {
      // captured as a config-ish base URL; treated as a GET dependency hint
      facts.httpCalls.push({ method: 'ANY', url: resolve(m[2]), line: ln, fn: currentFn });
      facts.capabilities.add('http-client');
    }
    if (/grpc\.(insecure_channel|secure_channel|Dial|DialContext|NewClient)|ManagedChannelBuilder|grpc\.aio/.test(l)) facts.capabilities.add('grpc');
    if (/websockets\.connect|websocket\.Dial|WebSocketClient/.test(l)) facts.capabilities.add('ws');

    // ---- env
    for (const em of l.matchAll(/(?:os\.environ(?:\.get)?\s*[\[(]\s*["']([A-Z0-9_]+)["']|os\.getenv\(\s*["']([A-Z0-9_]+)["']|os\.Getenv\(\s*"([A-Z0-9_]+)"|System\.getenv\(\s*"([A-Z0-9_]+)"|ENV(?:\.fetch)?\s*[\[(]\s*["']([A-Z0-9_]+)["']|getenv\(\s*["']([A-Z0-9_]+)["']|env::var\(\s*"([A-Z0-9_]+)"|\$\{([A-Z][A-Z0-9_]+)(?::[^}]*)?\}|Environment\.GetEnvironmentVariable\(\s*"([A-Z0-9_]+)")/g)) {
      const key = em.slice(1).find(Boolean);
      if (key) facts.envRefs.push({ key, line: ln });
    }
    if (lang === 'py' && (m = l.match(/^\s*([A-Z][A-Z0-9_]+)\s*(?::\s*\w+)?\s*=\s*(?:Field\(|None|"|'|\d)/)) && /settings|config/i.test(rel)) facts.envRefs.push({ key: m[1], line: ln });
    if ((lang === 'java' || lang === 'kotlin') && (m = l.match(/@Value\s*\(\s*"\$\{([\w.-]+)/))) facts.envRefs.push({ key: m[1].toUpperCase().replace(/[.-]/g, '_'), line: ln });

    // ---- messaging
    if ((m = l.match(/\.(?:send|produce|send_and_wait|Produce|Send|SendMessage|WriteMessages)\(\s*(?:topic\s*=\s*)?(f?["'`])([^"'`]+)["'`]/)) || (m = l.match(/\.(?:send|produce)\(\s*(?:topic\s*=\s*)?([A-Z][A-Z0-9_]+)/))) {
      const t = resolve(m[2] ?? constStrings.get(m[1]) ?? `{{${m[1]}}}`);
      if (/kafka|producer|topic|KafkaTemplate|template/i.test(l) || /kafka/i.test(rel)) {
        facts.messaging.push({ system: 'kafka', op: 'produce', topic: t, line: ln, fn: currentFn });
        facts.capabilities.add('kafka');
      }
    }
    if ((m = l.match(/(?:KafkaConsumer|AIOKafkaConsumer|kafka\.NewReader|NewConsumer|\.subscribe|\.Subscribe|Topic:)\s*\(?\s*(?:\[\s*)?(?:topics?\s*=\s*)?(?:\[\s*)?(f?["'`])([^"'`]+)["'`]/))) {
      facts.messaging.push({ system: 'kafka', op: 'consume', topic: resolve(m[2]), line: ln, fn: currentFn });
      facts.capabilities.add('kafka');
    }
    if ((m = l.match(/basic_publish\(.*routing_key\s*=\s*["']([^"']+)["']/)) || (m = l.match(/\.(?:Publish|publish|convertAndSend|PublishWithContext)\(\s*(?:ctx\s*,\s*)?["']([^"']*)["']\s*,\s*["']([^"']+)["']/))) {
      const topic = m[2] ? [m[1], m[2]].filter(Boolean).join('/') : m[1];
      if (/rabbit|amqp|channel|ch\.|exchange|routing/i.test(l) || /rabbit|amqp/i.test(rel)) {
        facts.messaging.push({ system: 'rabbitmq', op: 'produce', topic: resolve(topic), line: ln, fn: currentFn });
        facts.capabilities.add('rabbitmq');
      }
    }
    if ((m = l.match(/basic_consume\(.*queue\s*=\s*["']([^"']+)["']/)) || (m = l.match(/\.(?:Consume|consume)\(\s*(?:ctx\s*,\s*)?["']([^"']+)["']/)) || (m = l.match(/queue_declare\(\s*(?:queue\s*=\s*)?["']([^"']+)["']/))) {
      facts.messaging.push({ system: 'rabbitmq', op: 'consume', topic: resolve(m[1]), line: ln, fn: currentFn });
      facts.capabilities.add('rabbitmq');
    }
    if ((m = l.match(/(?:sqs|client)\.(send_message|receive_message|SendMessage|ReceiveMessage)\(.*(?:QueueUrl|queue_url)\s*[:=]\s*(f?["'`])([^"'`]+)["'`]/))) {
      facts.messaging.push({ system: 'sqs', op: /send/i.test(m[1]) ? 'produce' : 'consume', topic: resolve(m[2]).split('/').pop()!, line: ln, fn: currentFn });
      facts.capabilities.add('sqs');
    }

    // ---- SQL / tables
    if (looksLikeSql(l)) {
      for (const t of tablesFromSql(l)) facts.tables.push({ ...t, line: ln });
      facts.capabilities.add('db');
    }
    if (lang === 'py' && (m = l.match(/(?:session|db\.session|db)\.query\(\s*([A-Z][A-Za-z0-9_]*)/))) { facts.tables.push({ name: m[1], op: 'read', line: ln }); facts.capabilities.add('db'); }
    if (lang === 'py' && (m = l.match(/\b([A-Z][A-Za-z0-9_]*)\.objects\.(?:filter|get|all|create|update|delete|bulk_create)/))) { facts.tables.push({ name: m[1], op: /create|update|delete/.test(l) ? 'write' : 'read', line: ln }); facts.capabilities.add('db'); }
    if (lang === 'go' && (m = l.match(/\.(?:Table|Model)\(\s*(?:"([^"]+)"|&?([A-Z]\w+)\{\})/))) { facts.tables.push({ name: m[1] ?? m[2], op: 'unknown', line: ln }); facts.capabilities.add('db'); }
    if ((lang === 'java' || lang === 'kotlin') && (m = l.match(/extends\s+(?:Jpa|Crud|Paging(?:AndSorting)?|Mongo|Reactive\w*)Repository<\s*(\w+)/))) { facts.tables.push({ name: m[1], op: 'unknown', line: ln }); facts.capabilities.add('db'); }
    if (lang === 'csharp' && (m = l.match(/DbSet<(\w+)>/))) { facts.tables.push({ name: m[1], op: 'unknown', line: ln }); facts.capabilities.add('db'); }
    if (/\b(psycopg2|asyncpg|sqlalchemy|pymongo|motor|redis|pymysql|aiomysql|tortoise|peewee|prisma|gorm|sqlx|database\/sql|pgx|mongo-driver|jdbc|hibernate|JpaRepository|EntityFramework|Dapper|diesel|sea-orm)\b/.test(l) && /import|using|require|use\s/.test(l)) facts.capabilities.add('db');
    if (/\b(kafka|confluent_kafka|aiokafka|sarama|segmentio\/kafka-go|spring-kafka|KafkaTemplate|rdkafka)\b/.test(l) && /import|using|require|use\s/.test(l)) facts.capabilities.add('kafka');
    if (/\b(pika|aio_pika|amqp|streadway|rabbitmq|MassTransit|lapin)\b/.test(l) && /import|using|require|use\s/.test(l)) facts.capabilities.add('rabbitmq');
    if (/\b(requests|httpx|aiohttp|urllib3|net\/http|resty|RestTemplate|WebClient|OkHttp|HttpClient|Faraday|Guzzle|reqwest)\b/.test(l) && /import|using|require|use\s/.test(l)) facts.capabilities.add('http-client');
    if (/\b(fastapi|flask|django|starlette|sanic|tornado|gin|echo|fiber|chi|mux|spring|springframework\.web|javalin|ktor|sinatra|rails|laravel|actix|axum|rocket|warp)\b/i.test(l) && /import|using|require|use\s/.test(l)) facts.capabilities.add('http-server');

    // ---- data-flow facts (best effort): x.field = ..., dict/struct keys, x.field reads
    if (currentFn) {
      const cur = facts.functions.find((f) => f.name === currentFn) ?? currentClass?.methods.find((f) => f.name === currentFn);
      if (cur) {
        for (const wm of l.matchAll(/\b(?:self|this|[a-z_][A-Za-z0-9_]*)\.([a-z_][A-Za-z0-9_]*)\s*(?:=[^=]|\+=|-=)/g)) if (isFieldName(wm[1])) (cur.writes ??= []).includes(wm[1]) || cur.writes!.push(wm[1]);
        for (const km of l.matchAll(/["']([a-z_][A-Za-z0-9_]{1,40})["']\s*:/g)) if (isFieldName(km[1])) (cur.writes ??= []).includes(km[1]) || cur.writes!.push(km[1]);
        for (const km of l.matchAll(/\b([a-z_][A-Za-z0-9_]{1,40})\s*=\s*[^=]/g)) if (lang === 'py' && isFieldName(km[1]) && /\(\s*$|,\s*$/.test(l.slice(0, km.index)) ) (cur.writes ??= []).includes(km[1]) || cur.writes!.push(km[1]);
        for (const km of l.matchAll(/\b([A-Z][a-z]+[A-Za-z0-9]*)\s*[:=]\s*/g)) if (lang === 'go' && isFieldName(km[1].charAt(0).toLowerCase() + km[1].slice(1))) (cur.writes ??= []).includes(km[1]) || cur.writes!.push(km[1]);
        for (const rm of l.matchAll(/\.([a-z_][A-Za-z0-9_]*)\b(?!\s*\()/g)) if (isFieldName(rm[1])) (cur.reads ??= []).includes(rm[1]) || cur.reads!.push(rm[1]);
        for (const om of l.matchAll(/\b([A-Z][a-z]+[A-Za-z0-9]*)\s*\(/g)) if (!/^(Column|String|Integer|Exception|Error|Optional|List|Dict|Field|Depends|Query|Body|Path|Header|APIRouter|FastAPI|Flask|Blueprint|Session|Base|Bool|Float|Int|Print|Println|Sprintf|Errorf|New)$/.test(om[1])) (cur.objects ??= []).includes(om[1]) || cur.objects!.push(om[1]);
        // JVM / C# bean style: visit.setPetId(petId) writes petId, owner.getPetIds() reads petIds
        if (braceLang) {
          for (const sm of l.matchAll(/\.set([A-Z][A-Za-z0-9_]*)\s*\(\s*([^()]*?)\s*\)/g)) {
            const f = sm[1].charAt(0).toLowerCase() + sm[1].slice(1);
            if (!isFieldName(f)) continue;
            (cur.writes ??= []).includes(f) || cur.writes!.push(f);
            const arg = sm[2];
            const lit = arg.match(/^(?:"([^"]*)"|'([^']*)'|(\d+(?:\.\d+)?)|(true|false)|([A-Z][A-Z0-9_]*(?:\.[A-Z][A-Z0-9_]*)?))$/);
            if (lit) (cur.writeValues ??= {})[f] = lit[1] ?? lit[2] ?? lit[3] ?? lit[4] ?? lit[5];
            else if (/^[a-z]\w*$/.test(arg) && cur.params?.includes(arg)) (cur.writeValues ??= {})[f] = `@param:${arg}`;
          }
          for (const gm of l.matchAll(/\.(?:get|is)([A-Z][A-Za-z0-9_]*)\s*\(\s*\)/g)) {
            const f = gm[1].charAt(0).toLowerCase() + gm[1].slice(1);
            if (isFieldName(f)) (cur.reads ??= []).includes(f) || cur.reads!.push(f);
          }
        }
      }
    }
    // ---- internal calls (best effort)
    if (currentFn && !(braceLang && fname)) {
      // receiver.callee( | ).callee( (chained: receiver unknown) | callee( (bare / this.)
      const compact = l.replace(/\s*\.\s*/g, '.');
      for (const cm of compact.matchAll(/(?:([A-Za-z_][A-Za-z0-9_]*)|([)\]"']))?(\.)?\b([a-z_][A-Za-z0-9_]{2,})\s*\(/g)) {
        const callee = cm[4];
        if (/^(if|for|while|switch|return|print|len|str|int|range|isinstance|super|catch|func|def|fmt|make|append|new|await|async|elif|except|with|not|and|or|in|is|log|require|import|println|printf|sprintf|errorf|assert|throw|typeof|delete|void|do|try|foreach|each|map|filter|puts)$/.test(callee)) continue;
        if (braceLang && /^(synchronized|when|orElseThrow|orElse|orElseGet|ifPresent|thenReturn|thenApply|flatMap|subscribe|block|retrieve|bodyToMono|bodyToFlux|build|toList|collect|stream|forEach|equals|hashCode|toString|valueOf|format|getClass|isEmpty|isPresent|size|length|contains|of|get|set|add|put|remove|apply|accept|test|run|call|transform|onErrorResume|onErrorReturn|doOnNext|thenAccept|joining|toArray|iterator|hasNext|next|compareTo|matches|split|trim|substring|indexOf|charAt|startsWith|endsWith|toLowerCase|toUpperCase|replace|concat|info|debug|warn|error|trace|getLogger|just|empty|defer|fromIterable|zip|then|uri|header|headers|body|bodyValue|exchange|onStatus|timeout|retry|cache)$/.test(callee)) continue;
        let receiver: string | undefined = cm[3] ? (cm[1] ?? '?') : undefined;
        if (receiver === 'this' || receiver === 'self' || receiver === 'cls') receiver = undefined;
        const rt = receiverType(receiver);
        facts.calls.push({ caller: currentFn, callee, line: ln, receiver, receiverType: rt });
      }
    }
  }
  return facts;
}
