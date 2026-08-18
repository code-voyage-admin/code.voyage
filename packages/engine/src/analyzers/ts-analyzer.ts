import ts from 'typescript';
import { countLines } from './fs.js';
import {
  emptyFacts,
  HTTP_METHODS,
  isFieldName,
  looksLikeSql,
  tablesFromSql,
  type FileFacts,
  type FunctionFact,
} from './facts.js';

export interface TsFileFacts extends FileFacts {
  /** app.use('/prefix', router) */
  mounts: { prefix: string; ident: string; line: number }[];
  /** import bindings: local identifier -> module spec */
  bindings: Record<string, string>;
  /** exported identifiers (for router resolution) */
  exports: string[];
}

const ROUTER_OBJ = /^(app|router|server|fastify|api|route|r|express|koa|hono|v\d+|.*[Rr]outer|.*[Aa]pp|.*[Ss]erver)$/;
const HTTP_CLIENT_OBJ = /^(axios|got|ky|superagent|http|https|request|fetch|needle|undici|.*[Cc]lient|.*[Aa]pi|httpService|this\.http|this\.httpService|this\.client|.*Http)$/;
const HTTP_CLIENT_LIBS = ['axios', 'got', 'ky', 'superagent', 'node-fetch', 'undici', 'needle', 'cross-fetch', '@nestjs/axios'];
const DB_LIBS = ['pg', 'mysql', 'mysql2', 'knex', 'sequelize', 'typeorm', '@prisma/client', 'prisma', 'mongoose', 'mongodb', 'sqlite3', 'better-sqlite3', 'drizzle-orm', 'objection', 'bookshelf', 'ioredis', 'redis', 'kysely', 'postgres', 'slonik'];

export function analyzeTsFile(rel: string, text: string): TsFileFacts {
  const facts: TsFileFacts = { ...emptyFacts(rel, /\.tsx?$/.test(rel) ? 'ts' : 'js'), mounts: [], bindings: {}, exports: [] };
  facts.loc = countLines(text);
  const kind = rel.endsWith('.tsx') || rel.endsWith('.jsx') ? ts.ScriptKind.TSX : rel.endsWith('.js') || rel.endsWith('.mjs') || rel.endsWith('.cjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  let sf: ts.SourceFile;
  try {
    sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
  } catch {
    return facts;
  }
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const endLine = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1;

  const constStrings = new Map<string, string>(); // NAME -> 'literal', also OBJ.key
  const baseUrls = new Map<string, string>(); // clientVar -> baseURL text
  const fnStack: string[] = [];
  const inlineHandlers = new Map<ts.Node, string>(); // callback node -> synthetic function name
  const currentFn = () => (fnStack.length ? fnStack[fnStack.length - 1] : undefined);
  const hasDefaultOrNamedExport = (n: ts.Node) => !!ts.getModifiers?.(n as ts.HasModifiers)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  let controllerPrefix: string | undefined;

  const strOf = (n: ts.Node | undefined): string | undefined => {
    if (!n) return undefined;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (ts.isTemplateExpression(n)) {
      let s = n.head.text;
      for (const span of n.templateSpans) {
        const inner = strOf(span.expression);
        s += (inner !== undefined && inner !== '' ? inner : `{{${exprPlaceholder(span.expression)}}}`) + span.literal.text;
      }
      return s;
    }
    if (ts.isIdentifier(n)) return constStrings.get(n.text) ?? (/^[A-Z][A-Z0-9_]*$/.test(n.text) || /url|base|host|endpoint/i.test(n.text) ? `{{${n.text}}}` : `{{${n.text}}}`);
    if (ts.isPropertyAccessExpression(n)) {
      const t = n.getText(sf);
      if (constStrings.has(t)) return constStrings.get(t);
      const env = envKeyOf(n);
      if (env) return `{{${env}}}`;
      return `{{${t}}}`;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = strOf(n.left);
      const b = strOf(n.right);
      if (a !== undefined || b !== undefined) return `${a ?? ''}${b ?? ''}`;
    }
    if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      // process.env.X ?? 'http://default' -> prefer the literal default, but keep env hint
      const right = strOf(n.right);
      const left = strOf(n.left);
      if (right && !right.startsWith('{{')) return right;
      return left ?? right;
    }
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n)) return strOf(n.expression);
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(get|getOrThrow)$/.test(n.expression.name.text)) {
      // configService.get('RISK_URL')
      const k = strOf(n.arguments[0]);
      if (k && /^[A-Z0-9_]+$/.test(k)) return `{{${k}}}`;
    }
    return undefined;
  };

  const envKeyOf = (n: ts.Node): string | undefined => {
    // process.env.X | process.env['X'] | import.meta.env.X | Deno.env.get('X')
    if (ts.isPropertyAccessExpression(n)) {
      const objText = n.expression.getText(sf);
      if (objText === 'process.env' || objText === 'import.meta.env') return n.name.text;
    }
    if (ts.isElementAccessExpression(n)) {
      const objText = n.expression.getText(sf);
      if ((objText === 'process.env' || objText === 'import.meta.env') && ts.isStringLiteral(n.argumentExpression)) return n.argumentExpression.text;
    }
    if (ts.isCallExpression(n) && n.expression.getText(sf) === 'Deno.env.get' && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) return (n.arguments[0] as ts.StringLiteral).text;
    return undefined;
  };

  const exprPlaceholder = (e: ts.Expression): string => {
    const env = envKeyOf(e);
    if (env) return env;
    const t = e.getText(sf);
    if (constStrings.has(t)) return constStrings.get(t)!;
    return t.replace(/\s+/g, '');
  };

  const decoratorsOf = (n: ts.Node): string[] => {
    const decs = ts.canHaveDecorators(n) ? ts.getDecorators(n) : undefined;
    return (decs ?? []).map((d) => d.expression.getText(sf));
  };
  const decoratorCall = (n: ts.Node, name: RegExp): { name: string; args: ts.NodeArray<ts.Expression> } | undefined => {
    const decs = ts.canHaveDecorators(n) ? ts.getDecorators(n) : undefined;
    for (const d of decs ?? []) {
      if (ts.isCallExpression(d.expression)) {
        const id = d.expression.expression.getText(sf);
        if (name.test(id)) return { name: id, args: d.expression.arguments };
      } else if (name.test(d.expression.getText(sf))) {
        return { name: d.expression.getText(sf), args: ts.factory.createNodeArray() };
      }
    }
    return undefined;
  };

  const joinPath = (a: string | undefined, b: string | undefined) => {
    const p = `/${[a ?? '', b ?? ''].join('/')}`.replace(/\/+/g, '/');
    return p.length > 1 ? p.replace(/\/$/, '') : p;
  };

  const addFn = (name: string, n: ts.Node, exported: boolean, params?: string[]): FunctionFact => {
    const f: FunctionFact = { name, line: line(n), endLine: endLine(n), exported, params, decorators: decoratorsOf(n) };
    const fnLike = ts.isVariableDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) ? n.initializer : ts.isPropertyDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) ? n.initializer : ts.isFunctionLike(n) ? n : undefined;
    if (fnLike && ts.isFunctionLike(fnLike)) {
      f.paramTypes = fnLike.parameters.map((p) => (p.type ? p.type.getText(sf).replace(/\s+/g, ' ').slice(0, 120) : ''));
      if (fnLike.type) f.returnType = fnLike.type.getText(sf).replace(/\s+/g, ' ').slice(0, 120);
      const body = (fnLike as ts.FunctionLikeDeclaration).body;
      if (body) {
        const writes = new Set<string>();
        const reads = new Set<string>();
        const objects = new Set<string>();
        const writeValues: Record<string, string> = {};
        const lit = (e: ts.Expression | undefined) => (e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : e && ts.isNumericLiteral(e) ? e.text : e && (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) ? e.getText(sf) : undefined);
        const walk = (x: ts.Node) => {
          if (ts.isPropertyAssignment(x) && (ts.isIdentifier(x.name) || ts.isStringLiteral(x.name)) && isFieldName(x.name.text)) { writes.add(x.name.text); const v = lit(x.initializer); if (v !== undefined) writeValues[x.name.text] = v; }
          else if (ts.isShorthandPropertyAssignment(x) && isFieldName(x.name.text)) writes.add(x.name.text);
          else if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(x.left) && isFieldName(x.left.name.text)) { writes.add(x.left.name.text); const v = lit(x.right); if (v !== undefined) writeValues[x.left.name.text] = v; }
          else if (ts.isPropertyAccessExpression(x) && isFieldName(x.name.text) && !(ts.isCallExpression(x.parent) && x.parent.expression === x)) {
            const root = x.expression.getText(sf).split(/[.(\[]/)[0];
            if (!/^(this|process|console|Math|JSON|Object|Array|Promise|Number|String|Date|Buffer|res|response|router|app|logger|log|fs|path|os|util|http|https|axios|express|_)$/.test(root)) reads.add(x.name.text);
          }
          if (ts.isTypeReferenceNode(x) && ts.isIdentifier(x.typeName) && /^[A-Z][A-Za-z0-9]+$/.test(x.typeName.text) && !/^(Promise|Array|Record|Partial|Pick|Omit|Map|Set|Date|Error|Buffer|Request|Response|NextFunction|Router|Express|Pool|Kafka|Producer|Consumer|Channel|Redis|Number|String|Boolean|Object|Function|Readonly|Required)$/.test(x.typeName.text)) objects.add(x.typeName.text);
          if (ts.isNewExpression(x) && ts.isIdentifier(x.expression) && /^[A-Z]/.test(x.expression.text) && !/^(Error|Date|Map|Set|Promise|Pool|Kafka|Redis|URL|Buffer|Array|Object|Router|Server)$/.test(x.expression.text)) objects.add(x.expression.text);
          ts.forEachChild(x, walk);
        };
        walk(body);
        for (const pt of f.paramTypes) { const m = pt.match(/^([A-Z][A-Za-z0-9]+)/); if (m && !/^(Request|Response|NextFunction|FastifyRequest|FastifyReply|Context)$/.test(m[1])) objects.add(m[1]); }
        if (f.returnType) { const m = f.returnType.match(/(?:Promise<)?([A-Z][A-Za-z0-9]+)/); if (m && !/^(Promise|Response|Array|Record)$/.test(m[1])) objects.add(m[1]); }
        // destructured params ({ merchantId, amount }) are reads
        for (const p of fnLike.parameters) if (ts.isObjectBindingPattern(p.name)) for (const el of p.name.elements) { const nm = (el.propertyName ?? el.name).getText(sf); if (isFieldName(nm)) reads.add(nm); }
        if (writes.size) f.writes = [...writes].slice(0, 60);
        if (Object.keys(writeValues).length) f.writeValues = writeValues;
        if (reads.size) f.reads = [...reads].slice(0, 80);
        if (objects.size) f.objects = [...objects].slice(0, 20);
      }
    }
    return f;
  };

  // pre-pass: collect const strings and imports
  const collectConst = (decl: ts.VariableDeclaration) => {
    if (!decl.initializer) return;
    if (ts.isIdentifier(decl.name)) {
      const s = ts.isStringLiteral(decl.initializer) || ts.isNoSubstitutionTemplateLiteral(decl.initializer) ? decl.initializer.text : undefined;
      if (s !== undefined) constStrings.set(decl.name.text, s);
      else {
        const env = envKeyOf(decl.initializer) ?? (ts.isNonNullExpression(decl.initializer) || ts.isAsExpression(decl.initializer) ? envKeyOf(decl.initializer.expression) : undefined);
        if (env) constStrings.set(decl.name.text, `{{${env}}}`);
        else if (ts.isBinaryExpression(decl.initializer) || ts.isTemplateExpression(decl.initializer)) {
          const v = strOf(decl.initializer);
          if (v && (v.includes('{{') || /^https?:\/\//.test(v))) constStrings.set(decl.name.text, v);
        }
      }
      if (ts.isObjectLiteralExpression(decl.initializer)) {
        for (const p of decl.initializer.properties) {
          if (ts.isPropertyAssignment(p) && (ts.isStringLiteral(p.initializer) || ts.isNoSubstitutionTemplateLiteral(p.initializer))) {
            const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : undefined;
            if (key) constStrings.set(`${decl.name.text}.${key}`, p.initializer.text);
          }
        }
      }
      // axios.create({ baseURL })
      if (ts.isCallExpression(decl.initializer)) {
        const ce = decl.initializer;
        const calleeText = ce.expression.getText(sf);
        if (/(axios|got|ky)\.(create|extend)$|^wretch$|createClient$/.test(calleeText) && ce.arguments[0]) {
          const arg = ce.arguments[0];
          if (ts.isObjectLiteralExpression(arg)) {
            for (const p of arg.properties) {
              if (ts.isPropertyAssignment(p) && /^(baseURL|baseUrl|prefixUrl|url|host)$/.test(p.name.getText(sf))) {
                const v = strOf(p.initializer);
                if (v) baseUrls.set(decl.name.text, v);
              }
            }
          } else {
            const v = strOf(arg);
            if (v) baseUrls.set(decl.name.text, v);
          }
        }
      }
    }
  };
  ts.forEachChild(sf, function pre(n) {
    if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) collectConst(d);
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      facts.imports.push({ spec, line: line(n) });
      const c = n.importClause;
      if (c?.name) facts.bindings[c.name.text] = spec;
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) facts.bindings[c.namedBindings.name.text] = spec;
        else for (const el of c.namedBindings.elements) facts.bindings[el.name.text] = spec;
      }
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) {
      facts.imports.push({ spec: n.moduleReference.expression.text, line: line(n) });
      facts.bindings[n.name.text] = n.moduleReference.expression.text;
    }
    if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) facts.imports.push({ spec: n.moduleSpecifier.text, line: line(n) });
    if (ts.isExportAssignment(n)) facts.exports.push(n.expression.getText(sf));
    if (ts.isExportDeclaration(n) && n.exportClause && ts.isNamedExports(n.exportClause)) for (const el of n.exportClause.elements) facts.exports.push(el.name.text);
  });

  const visit = (n: ts.Node, depth = 0) => {
    const inlineName = inlineHandlers.get(n);
    if (inlineName) {
      fnStack.push(inlineName);
      ts.forEachChild(n, (c) => visit(c, depth + 1));
      fnStack.pop();
      return;
    }
    // ---- declarations
    if (ts.isClassDeclaration(n) && n.name) {
      const decs = decoratorsOf(n);
      const ctrl = decoratorCall(n, /^(Controller|RestController|RequestMapping|Router)$/);
      const prevPrefix = controllerPrefix;
      if (ctrl) controllerPrefix = strOf(ctrl.args[0]) ?? '';
      const methods: FunctionFact[] = [];
      for (const m of n.members) {
        if ((ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m)) && m.name) {
          const mname = ts.isConstructorDeclaration(m) ? 'constructor' : m.name.getText(sf);
          methods.push(addFn(mname, m, true, m.parameters.map((p) => p.name.getText(sf))));
          // Nest style endpoints
          const rd = decoratorCall(m, /^(Get|Post|Put|Patch|Delete|Head|Options|All|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping)$/);
          if (rd) {
            const method = rd.name.replace(/Mapping$/, '').toUpperCase().replace('REQUEST', 'ANY');
            facts.endpoints.push({ method: method === 'ALL' ? 'ANY' : method, path: joinPath(controllerPrefix, strOf(rd.args[0]) ?? ''), line: line(m), handler: `${n.name.text}.${mname}`, protocol: 'REST' });
            facts.capabilities.add('http-server');
          }
          const mp = decoratorCall(m, /^(MessagePattern|EventPattern|SubscribeMessage|KafkaListener|RabbitListener|SqsMessageHandler|OnEvent)$/);
          if (mp) {
            const topic = strOf(mp.args[0]) ?? 'unknown';
            if (/SubscribeMessage/.test(mp.name)) {
              facts.endpoints.push({ method: 'WS', path: topic, line: line(m), handler: `${n.name.text}.${mname}`, protocol: 'WEBSOCKET' });
              facts.capabilities.add('ws');
            } else if (/Kafka|MessagePattern|EventPattern/.test(mp.name)) {
              facts.messaging.push({ system: 'kafka', op: 'consume', topic, line: line(m), fn: mname });
              facts.capabilities.add('kafka');
            } else if (/Rabbit/.test(mp.name)) {
              facts.messaging.push({ system: 'rabbitmq', op: 'consume', topic, line: line(m), fn: mname });
              facts.capabilities.add('rabbitmq');
            } else if (/Sqs/.test(mp.name)) {
              facts.messaging.push({ system: 'sqs', op: 'consume', topic, line: line(m), fn: mname });
              facts.capabilities.add('sqs');
            }
          }
          const grpc = decoratorCall(m, /^GrpcMethod$/);
          if (grpc) {
            facts.endpoints.push({ method: 'GRPC', path: `${strOf(grpc.args[0]) ?? n.name.text}/${strOf(grpc.args[1]) ?? mname}`, line: line(m), handler: `${n.name.text}.${mname}`, protocol: 'GRPC' });
            facts.capabilities.add('grpc');
          }
        }
        if (ts.isPropertyDeclaration(m) && m.initializer && (ts.isArrowFunction(m.initializer) || ts.isFunctionExpression(m.initializer))) {
          methods.push(addFn(m.name.getText(sf), m, true));
        }
      }
      const ext = n.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression.getText(sf);
      facts.classes.push({ name: n.name.text, line: line(n), endLine: endLine(n), methods, decorators: decs, extends: ext });
      const entity = decoratorCall(n, /^(Entity|Table|Schema|Model)$/);
      if (entity || /Entity$|Model$|Schema$/.test(n.name.text)) {
        const table = strOf(entity?.args[0]);
        facts.types.push({ name: n.name.text, line: line(n), endLine: endLine(n), kind: entity ? 'model' : 'class', fields: n.members.filter(ts.isPropertyDeclaration).map((p) => p.name.getText(sf)) });
        if (table) facts.tables.push({ name: table, op: 'unknown', line: line(n) });
        if (entity) facts.capabilities.add('db'); // only real ORM decorators imply a database
      }
      if (hasDefaultOrNamedExport(n)) facts.exports.push(n.name.text);
      fnStack.push(n.name.text);
      ts.forEachChild(n, (c) => visit(c, depth + 1));
      fnStack.pop();
      controllerPrefix = prevPrefix;
      return;
    }
    if (ts.isFunctionDeclaration(n) && n.name) {
      const f = addFn(n.name.text, n, hasDefaultOrNamedExport(n), n.parameters.map((p) => p.name.getText(sf)));
      if (depth <= 1) facts.functions.push(f);
      if (f.exported) facts.exports.push(n.name.text);
      fnStack.push(n.name.text);
      ts.forEachChild(n, (c) => visit(c, depth + 1));
      fnStack.pop();
      return;
    }
    if (ts.isVariableStatement(n)) {
      const exported = hasDefaultOrNamedExport(n);
      for (const d of n.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
          if (depth <= 1) facts.functions.push(addFn(d.name.text, d, exported, d.initializer.parameters.map((p) => p.name.getText(sf))));
          if (exported) facts.exports.push(d.name.text);
          fnStack.push(d.name.text);
          ts.forEachChild(d.initializer, (c) => visit(c, depth + 1));
          fnStack.pop();
          continue;
        }
        if (exported && ts.isIdentifier(d.name)) facts.exports.push(d.name.text);
        if (d.initializer) visit(d.initializer, depth + 1);
      }
      return;
    }
    if ((ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n)) && n.body) {
      const mname = ts.isConstructorDeclaration(n) ? 'constructor' : n.name.getText(sf);
      fnStack.push(mname);
      ts.forEachChild(n, (c) => visit(c, depth + 1));
      fnStack.pop();
      return;
    }
    if (ts.isPropertyDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) {
      fnStack.push(n.name.getText(sf));
      ts.forEachChild(n.initializer, (c) => visit(c, depth + 1));
      fnStack.pop();
      return;
    }
    if (ts.isInterfaceDeclaration(n)) {
      facts.types.push({ name: n.name.text, line: line(n), endLine: endLine(n), kind: 'interface', fields: n.members.map((m) => m.name?.getText(sf) ?? '').filter(Boolean) });
      return;
    }
    if (ts.isTypeAliasDeclaration(n) && ts.isTypeLiteralNode(n.type)) {
      facts.types.push({ name: n.name.text, line: line(n), endLine: endLine(n), kind: 'type', fields: n.type.members.map((m) => m.name?.getText(sf) ?? '').filter(Boolean) });
      return;
    }
    if (ts.isEnumDeclaration(n)) {
      facts.types.push({ name: n.name.text, line: line(n), endLine: endLine(n), kind: 'enum', fields: n.members.map((m) => m.name.getText(sf)) });
      return;
    }

    // ---- env
    const env = envKeyOf(n);
    if (env) facts.envRefs.push({ key: env, line: line(n) });

    // ---- calls
    if (ts.isCallExpression(n)) handleCall(n);

    // ---- SQL in strings/templates
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && n.getText(sf).length > 12) {
      const s = ts.isTemplateExpression(n) ? n.getText(sf) : n.text;
      if (looksLikeSql(s)) {
        for (const t of tablesFromSql(s)) facts.tables.push({ ...t, line: line(n) });
        facts.capabilities.add('db');
      }
    }
    ts.forEachChild(n, (c) => visit(c, depth + 1));
  };

  const handleCall = (n: ts.CallExpression) => {
    const callee = n.expression;
    const args = n.arguments;
    const fn = currentFn();
    // require('x')
    if (ts.isIdentifier(callee) && callee.text === 'require' && args[0] && ts.isStringLiteral(args[0])) {
      facts.imports.push({ spec: args[0].text, line: line(n) });
      const parent = n.parent;
      if (ts.isVariableDeclaration(parent)) {
        if (ts.isIdentifier(parent.name)) facts.bindings[parent.name.text] = args[0].text;
        else if (ts.isObjectBindingPattern(parent.name)) for (const el of parent.name.elements) facts.bindings[el.name.getText(sf)] = args[0].text;
      }
      return;
    }
    // fetch(url, {method})
    if (ts.isIdentifier(callee) && /^(fetch|ofetch|\$fetch)$/.test(callee.text) && args[0]) {
      const url = strOf(args[0]);
      let method = 'GET';
      if (args[1] && ts.isObjectLiteralExpression(args[1])) {
        for (const p of args[1].properties) if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'method') method = (strOf(p.initializer) ?? 'GET').toUpperCase();
      }
      if (url) facts.httpCalls.push({ method, url, line: line(n), fn });
      facts.capabilities.add('http-client');
    }
    // axios({url, method})
    if (ts.isIdentifier(callee) && /^(axios|got|ky|request|superagent)$/.test(callee.text) && args[0]) {
      let url = strOf(args[0]);
      let method = 'GET';
      if (ts.isObjectLiteralExpression(args[0])) {
        for (const p of args[0].properties) {
          if (!ts.isPropertyAssignment(p)) continue;
          const k = p.name.getText(sf);
          if (k === 'url') url = strOf(p.initializer);
          if (k === 'method') method = (strOf(p.initializer) ?? 'GET').toUpperCase();
        }
      }
      if (url) facts.httpCalls.push({ method, url, line: line(n), fn });
      facts.capabilities.add('http-client');
    }
    // internal calls: foo() / this.bar() / obj.baz()
    if (fn) {
      const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      if (calleeName && !/^(require|console|fetch|then|catch|map|forEach|filter|push|reduce|find|some|every|includes|join|split|json|status|send|log|toString|get|set)$/.test(calleeName)) {
        facts.calls.push({ caller: fn, callee: calleeName, line: line(n) });
      }
    }
    if (!ts.isPropertyAccessExpression(callee)) return;
    const objText = callee.expression.getText(sf);
    const objRoot = objText.split(/[.(]/)[0];
    const name = callee.name.text;

    // Express-like endpoints: app.get('/x', handler)
    if (HTTP_METHODS.includes(name) && args[0] && ROUTER_OBJ.test(objText) && !HTTP_CLIENT_OBJ.test(objText)) {
      const p = strOf(args[0]);
      if (p && (p.startsWith('/') || p.startsWith('{{'))) {
        const method = name === 'all' ? 'ANY' : name.toUpperCase();
        const last = args.length > 1 ? args[args.length - 1] : undefined;
        let handler = last ? last.getText(sf).split('\n')[0].slice(0, 60) : undefined;
        if (last && (ts.isArrowFunction(last) || ts.isFunctionExpression(last))) {
          const hname = `handler ${method} ${p}`;
          const hf = addFn(hname, last, false, last.parameters.map((x) => x.name.getText(sf)));
          facts.functions.push(hf);
          inlineHandlers.set(last, hname);
          handler = hname;
        } else if (last && ts.isIdentifier(last)) handler = last.text;
        facts.endpoints.push({ method, path: p, line: line(n), handler, protocol: 'REST' });
        facts.capabilities.add('http-server');
        return;
      }
    }
    // fastify.route({method, url}), hono style app.on
    if (name === 'route' && args[0] && ts.isObjectLiteralExpression(args[0]) && ROUTER_OBJ.test(objText)) {
      let method = 'GET';
      let url: string | undefined;
      for (const p of args[0].properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        const k = p.name.getText(sf);
        if (k === 'method') method = (strOf(p.initializer) ?? 'GET').toUpperCase();
        if (k === 'url' || k === 'path') url = strOf(p.initializer);
      }
      if (url) {
        facts.endpoints.push({ method, path: url, line: line(n), protocol: 'REST' });
        facts.capabilities.add('http-server');
      }
      return;
    }
    // app.use('/prefix', router)
    if (name === 'use' && ROUTER_OBJ.test(objText) && args.length >= 2 && (ts.isStringLiteral(args[0]) || ts.isNoSubstitutionTemplateLiteral(args[0]))) {
      const last = args[args.length - 1];
      const ident = ts.isIdentifier(last) ? last.text : ts.isCallExpression(last) ? last.expression.getText(sf) : last.getText(sf);
      facts.mounts.push({ prefix: args[0].text, ident, line: line(n) });
      // app.use('/api/x', createProxyMiddleware({ target: process.env.X_URL })) -> outbound proxy dependency
      if (ts.isCallExpression(last) && /proxy/i.test(last.expression.getText(sf))) {
        const cfg = last.arguments.find(ts.isObjectLiteralExpression);
        const target = cfg ? objProp(cfg, 'target') ?? objProp(cfg, 'url') : strOf(last.arguments[0]);
        if (target) {
          facts.httpCalls.push({ method: 'PROXY', url: target, line: line(n), fn, proxyPrefix: args[0].text } as any);
          facts.capabilities.add('http-client');
        }
      }
      return;
    }
    // websockets
    if ((name === 'ws' || name === 'websocket') && args[0] && ROUTER_OBJ.test(objText)) {
      facts.endpoints.push({ method: 'WS', path: strOf(args[0]) ?? '/', line: line(n), protocol: 'WEBSOCKET' });
      facts.capabilities.add('ws');
      return;
    }
    if (name === 'on' && args[0] && ts.isStringLiteral(args[0]) && args[0].text === 'connection' && /^(io|wss|ws|socket|server)$/i.test(objRoot)) {
      facts.endpoints.push({ method: 'WS', path: '/', line: line(n), protocol: 'WEBSOCKET' });
      facts.capabilities.add('ws');
      return;
    }
    // Kafka
    if (name === 'send' && args[0] && ts.isObjectLiteralExpression(args[0])) {
      const topic = objProp(args[0], 'topic');
      if (topic) {
        facts.messaging.push({ system: 'kafka', op: 'produce', topic, line: line(n), fn });
        facts.capabilities.add('kafka');
        return;
      }
    }
    if (name === 'subscribe' && args[0] && ts.isObjectLiteralExpression(args[0])) {
      const topic = objProp(args[0], 'topic');
      const topics = objPropArray(args[0], 'topics');
      const all = [...(topic ? [topic] : []), ...topics];
      if (all.length) {
        for (const t of all) facts.messaging.push({ system: 'kafka', op: 'consume', topic: t, line: line(n), fn });
        facts.capabilities.add('kafka');
        return;
      }
    }
    if (name === 'sendBatch' && args[0]) {
      facts.capabilities.add('kafka');
    }
    // NestJS ClientKafka.emit('topic') / send('pattern')
    if ((name === 'emit' || name === 'send') && args[0] && (ts.isStringLiteral(args[0]) || ts.isNoSubstitutionTemplateLiteral(args[0])) && /client|kafka|producer|bus|events?$/i.test(objText)) {
      const topic = args[0].text;
      if (/^[a-z0-9._-]+$/i.test(topic) && !/^(message|data|error|connection|close|open)$/i.test(topic)) {
        facts.messaging.push({ system: /rabbit|amqp/i.test(objText) ? 'rabbitmq' : 'kafka', op: 'produce', topic, line: line(n), fn });
        facts.capabilities.add(/rabbit|amqp/i.test(objText) ? 'rabbitmq' : 'kafka');
      }
      return;
    }
    // RabbitMQ (amqplib)
    if (name === 'sendToQueue' && args[0]) {
      const q = strOf(args[0]);
      if (q) facts.messaging.push({ system: 'rabbitmq', op: 'produce', topic: q, line: line(n), fn });
      facts.capabilities.add('rabbitmq');
      return;
    }
    if (name === 'publish' && args.length >= 2 && /channel|ch|amqp|rabbit|mq|exchange/i.test(objText)) {
      const ex = strOf(args[0]) ?? '';
      const key = strOf(args[1]) ?? '';
      facts.messaging.push({ system: 'rabbitmq', op: 'produce', topic: [ex, key].filter(Boolean).join('/') || 'default', line: line(n), fn });
      facts.capabilities.add('rabbitmq');
      return;
    }
    if (name === 'consume' && args[0] && /channel|ch|amqp|rabbit|mq/i.test(objText)) {
      const q = strOf(args[0]);
      if (q) facts.messaging.push({ system: 'rabbitmq', op: 'consume', topic: q, line: line(n), fn });
      facts.capabilities.add('rabbitmq');
      return;
    }
    if (name === 'bindQueue' && args.length >= 3) {
      const ex = strOf(args[1]) ?? '';
      const key = strOf(args[2]) ?? '';
      facts.messaging.push({ system: 'rabbitmq', op: 'consume', topic: [ex, key].filter(Boolean).join('/'), line: line(n), fn });
      facts.capabilities.add('rabbitmq');
      return;
    }
    // NATS
    if ((name === 'publish' || name === 'subscribe') && args[0] && /nats|nc|js|jetstream/i.test(objRoot)) {
      const subj = strOf(args[0]);
      if (subj) facts.messaging.push({ system: 'nats', op: name === 'publish' ? 'produce' : 'consume', topic: subj, line: line(n), fn });
      facts.capabilities.add('nats');
      return;
    }
    // Knex / query builders
    if (/^(from|into|table|insert|update|del|delete)$/.test(name) && args[0] && (ts.isStringLiteral(args[0])) && /^(knex|db|trx|qb|builder|this\.db|this\.knex|query|k)$/i.test(objRoot)) {
      facts.tables.push({ name: args[0].text, op: /^(from)$/.test(name) ? 'read' : 'write', line: line(n) });
      facts.capabilities.add('db');
    }
    // knex('table')
    // Prisma: prisma.payment.findMany()
    if (/^(findMany|findUnique|findFirst|create|createMany|update|updateMany|upsert|delete|deleteMany|count|aggregate|groupBy)$/.test(name) && ts.isPropertyAccessExpression(callee.expression)) {
      const model = callee.expression.name.text;
      const root = callee.expression.expression.getText(sf);
      if (/^(prisma|db|this\.prisma|this\.db|ctx\.prisma|ctx\.db)$/i.test(root)) {
        facts.tables.push({ name: model, op: /^(find|count|aggregate|groupBy)/.test(name) ? 'read' : 'write', line: line(n) });
        facts.capabilities.add('db');
      }
    }
    // Sequelize / TypeORM / Mongoose repository style
    if (/^(findAll|findOne|findByPk|findAndCountAll|bulkCreate|destroy|findById|findOneAndUpdate|updateOne|insertMany|deleteOne|deleteMany|updateMany|countDocuments)$/.test(name) && ts.isIdentifier(callee.expression)) {
      const model = callee.expression.text;
      if (/^[A-Z][a-z]/.test(model) && !/^(Promise|Array|Object|Math|JSON|Number|String|Date|Buffer|Map|Set)$/.test(model)) {
        facts.tables.push({ name: model, op: /^(find|count)/.test(name) ? 'read' : 'write', line: line(n) });
        facts.capabilities.add('db');
      }
    }
    if (name === 'getRepository' && args[0]) {
      facts.tables.push({ name: args[0].getText(sf), op: 'unknown', line: line(n) });
      facts.capabilities.add('db');
    }
    if (name === 'model' && /mongoose/i.test(objRoot) && args[0]) {
      const m = strOf(args[0]);
      if (m) facts.tables.push({ name: m, op: 'unknown', line: line(n) });
      facts.capabilities.add('db');
    }
    // SQL query
    if (/^(query|execute|raw|exec|run|all|prepare)$/.test(name) && args[0]) {
      const s = strOf(args[0]);
      if (s && looksLikeSql(s)) {
        for (const t of tablesFromSql(s)) facts.tables.push({ ...t, line: line(n) });
        facts.capabilities.add('db');
      }
    }
    // HTTP client: axios.get(url) / client.post('/path') / http.get / this.httpService.get
    if (HTTP_METHODS.includes(name) && name !== 'all' && args[0] && HTTP_CLIENT_OBJ.test(objText) && !ROUTER_OBJ.test(objText)) {
      let url = strOf(args[0]);
      if (url !== undefined) {
        const base = baseUrls.get(objRoot) ?? baseUrls.get(objText);
        if (base && !/^https?:\/\//.test(url) && !url.startsWith('{{')) url = base.replace(/\/$/, '') + (url.startsWith('/') ? url : '/' + url);
        else if (!base && !/^https?:\/\//.test(url) && !url.startsWith('{{') && objRoot !== 'axios' && objRoot !== 'fetch') url = `{{${objRoot}}}${url}`;
        facts.httpCalls.push({ method: name.toUpperCase(), url, line: line(n), fn });
        facts.capabilities.add('http-client');
      }
      return;
    }
    if (name === 'request' && args[0] && HTTP_CLIENT_OBJ.test(objText)) {
      let url: string | undefined;
      let method = 'GET';
      if (ts.isObjectLiteralExpression(args[0])) {
        url = objProp(args[0], 'url');
        method = (objProp(args[0], 'method') ?? 'GET').toUpperCase();
      } else url = strOf(args[0]);
      if (url) facts.httpCalls.push({ method, url, line: line(n), fn });
      facts.capabilities.add('http-client');
    }
    // grpc client
    if (name === 'loadPackageDefinition' || name === 'loadSync' && /proto/i.test(objText) || name === 'createClient' && /grpc/i.test(objText)) {
      facts.capabilities.add('grpc');
    }
  };

  const objProp = (o: ts.ObjectLiteralExpression, key: string): string | undefined => {
    for (const p of o.properties) {
      if (ts.isPropertyAssignment(p) && p.name.getText(sf) === key) return strOf(p.initializer);
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) return constStrings.get(key) ?? `{{${key}}}`;
    }
    return undefined;
  };
  const objPropArray = (o: ts.ObjectLiteralExpression, key: string): string[] => {
    for (const p of o.properties) {
      if (ts.isPropertyAssignment(p) && p.name.getText(sf) === key && ts.isArrayLiteralExpression(p.initializer)) {
        return p.initializer.elements.map((e) => strOf(e)).filter((x): x is string => !!x);
      }
    }
    return [];
  };

  ts.forEachChild(sf, (c) => visit(c, 0));

  // capabilities from imports
  for (const imp of facts.imports) {
    const s = imp.spec;
    if (HTTP_CLIENT_LIBS.includes(s) || s.startsWith('axios')) facts.capabilities.add('http-client');
    if (['express', 'fastify', 'koa', '@hapi/hapi', 'hono', '@nestjs/common', 'restify', 'next', 'h3', 'polka', '@trpc/server'].some((l) => s === l || s.startsWith(l + '/'))) facts.capabilities.add('http-server');
    if (DB_LIBS.some((l) => s === l || s.startsWith(l + '/'))) facts.capabilities.add('db');
    if (s === 'kafkajs' || s.startsWith('@confluentinc/kafka') || s === 'node-rdkafka' || s === '@nestjs/microservices') facts.capabilities.add('kafka');
    if (s === 'amqplib' || s === 'amqp-connection-manager' || s.startsWith('@golevelup/nestjs-rabbitmq')) facts.capabilities.add('rabbitmq');
    if (s === 'nats' || s === 'nats.ws') facts.capabilities.add('nats');
    if (s.startsWith('@aws-sdk/client-sqs') || s === 'sqs-consumer') facts.capabilities.add('sqs');
    if (s === 'ws' || s.startsWith('socket.io') || s === 'uWebSockets.js') facts.capabilities.add('ws');
    if (s.startsWith('@grpc/') || s === 'grpc' || s === 'nice-grpc' || s.startsWith('@connectrpc')) facts.capabilities.add('grpc');
    if (s === 'graphql' || s.startsWith('@apollo/') || s === 'apollo-server' || s.startsWith('graphql-yoga') || s.startsWith('type-graphql')) facts.capabilities.add('graphql');
  }
  return facts;
}
