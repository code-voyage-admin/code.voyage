/**
 * Regex-based analyzer for languages without a bundled parser (Python, Go, Java/Kotlin, Ruby, PHP, C#, Rust).
 * Deliberately conservative: it only records what it can see literally in the text.
 */
import { countLines } from './fs.js';
import { emptyFacts, isFieldName, looksLikeSql, tablesFromSql, type EndpointFact, type FileFacts, type FunctionFact } from './facts.js';

const LANG_BY_EXT: Record<string, string> = {
  '.py': 'py', '.go': 'go', '.java': 'java', '.kt': 'kotlin', '.rb': 'ruby', '.php': 'php', '.cs': 'csharp', '.rs': 'rust', '.scala': 'scala',
};

export function langOfExt(ext: string): string | undefined {
  return LANG_BY_EXT[ext];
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
  let currentClass: { name: string; line: number; methods: FunctionFact[]; decorators: string[]; indent: number } | undefined;
  let classPrefix = '';
  let pendingDecorators: string[] = [];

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
    if ((m = l.match(/^(?:export\s+|public\s+|abstract\s+|final\s+|data\s+|open\s+|sealed\s+|internal\s+)*(?:class|struct|interface|trait|record|enum|object)\s+([A-Za-z_][A-Za-z0-9_]*)/)) && !/^\s*(?:return|new)\b/.test(l)) {
      const name = m[1];
      const indent = raw.search(/\S/);
      currentClass = { name, line: ln, methods: [], decorators: pendingDecorators, indent };
      const ext = l.match(/(?:extends|:|<)\s*([A-Za-z_][A-Za-z0-9_.]*)/)?.[1];
      facts.classes.push({ name, line: ln, endLine: ln, methods: currentClass.methods, decorators: pendingDecorators, extends: ext });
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
      }
    }

    // ---- function
    let fname: string | undefined;
    let params: string[] | undefined;
    if (lang === 'py' && (m = l.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/))) { fname = m[1]; params = m[2].split(',').map((p) => p.trim().split(/[:=]/)[0]).filter((p) => p && p !== 'self' && p !== 'cls'); }
    else if (lang === 'go' && (m = l.match(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/))) { fname = m[1]; params = m[2].split(',').map((p) => p.trim().split(/\s+/)[0]).filter(Boolean); }
    else if ((lang === 'java' || lang === 'kotlin' || lang === 'csharp' || lang === 'scala') && (m = l.match(/^(?:(?:public|private|protected|static|final|async|override|open|suspend|fun|def|synchronized|abstract|virtual)\s+)*(?:[\w<>\[\],.?]+\s+)?([a-z][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:throws\s+[\w, ]+)?\s*(?:\{|=|:|$)/)) && !/^(if|for|while|switch|catch|return|new|else|synchronized|super|this)$/.test(m[1]) && !/[=;]\s*$/.test(l.replace(/\{$/, ''))) { fname = m[1]; params = m[2].split(',').map((p) => p.trim().split(/\s+/).pop()!).filter(Boolean); }
    else if (lang === 'ruby' && (m = l.match(/^def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_?!]*)/))) fname = m[1];
    else if (lang === 'php' && (m = l.match(/function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/))) fname = m[1];
    else if (lang === 'rust' && (m = l.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/))) fname = m[1];
    if (fname) {
      for (const ep of pendingEps) ep.handler = currentClass ? `${currentClass.name}.${fname}` : fname;
      pendingEps.length = 0;
      const indent = raw.search(/\S/);
      const f: FunctionFact = { name: fname, line: ln, endLine: ln, exported: !/^_/.test(fname), params, decorators: pendingDecorators };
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
    for (const f of facts.functions) if (currentFn === f.name) f.endLine = ln;
    if (currentClass) for (const f of currentClass.methods) if (currentFn === f.name) f.endLine = ln;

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
    } else if ((m = l.match(/\.(?:uri|baseUrl|url)\(\s*(f?["'`])((?:https?|lb):\/\/[^"'`]+|\{\{[^"'`]+)["'`]/))) {
      // Spring WebClient / RestClient fluent style: .uri("http://customers-service/owners/{id}")
      facts.httpCalls.push({ method: 'GET', url: resolve(m[2].replace(/^lb:\/\//, 'http://')), line: ln, fn: currentFn });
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
      }
    }
    // ---- internal calls (best effort)
    if (currentFn) {
      for (const cm of l.matchAll(/\b(?:self\.|this\.)?([a-z_][A-Za-z0-9_]{2,})\s*\(/g)) {
        const callee = cm[1];
        if (!/^(if|for|while|switch|return|print|len|str|int|range|isinstance|super|catch|func|def|fmt|make|append|new|await|async|elif|except|with|not|and|or|in|is|log|require|import|println|printf|sprintf|errorf|assert|throw|typeof|delete|void|do|try|foreach|each|map|filter|puts)$/.test(callee)) facts.calls.push({ caller: currentFn, callee, line: ln });
      }
    }
  }
  return facts;
}
