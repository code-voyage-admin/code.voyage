import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeRepository } from '../analyzers/analyze.js';
import { mapWorld } from '../world/mapper.js';
import type { KnowledgeGraph } from '../graph/types.js';
import type { World } from '../world/types.js';

export interface ServerOptions {
  port?: number;
  root?: string; // repository to analyze at startup
  viewerDir?: string;
  ai?: boolean;
  open?: boolean;
}

interface State {
  root?: string;
  graph?: KnowledgeGraph;
  world?: World;
  analyzing: boolean;
  log: string[];
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function findViewerDir(explicit?: string): string | undefined {
  if (explicit && fs.existsSync(explicit)) return explicit;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../../viewer/dist'), // packages/engine/dist/server -> packages/viewer/dist
    path.resolve(here, '../../viewer/dist'), // packages/engine/src/server -> packages/viewer/dist
    path.resolve(here, '../viewer'),
    path.resolve(process.cwd(), 'packages/viewer/dist'),
  ];
  return candidates.find((c) => fs.existsSync(path.join(c, 'index.html')));
}

/** Root of the Code.Voyage repository itself (used by the "Explore Code.Voyage itself" demo). */
function selfRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const c of [path.resolve(here, '../../../..'), path.resolve(here, '../../..'), process.cwd()]) {
    if (fs.existsSync(path.join(c, 'pnpm-workspace.yaml')) && fs.existsSync(path.join(c, 'packages', 'engine'))) return c;
  }
  return process.cwd();
}

export async function startServer(opts: ServerOptions = {}): Promise<http.Server> {
  const port = opts.port ?? 4173;
  const viewerDir = findViewerDir(opts.viewerDir);
  const state: State = { analyzing: false, log: [] };

  const runAnalysis = async (root: string, ai: boolean, onProgress: (m: string) => void) => {
    state.analyzing = true;
    state.log = [];
    try {
      const graph = await analyzeRepository(root, {
        ai,
        progress: (m) => {
          state.log.push(m);
          onProgress(m);
        },
      });
      const world = mapWorld(graph);
      state.root = path.resolve(root);
      state.graph = graph;
      state.world = world;
      // persist next to the repo for reuse
      try {
        const outDir = path.join(state.root, '.voyage');
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify(graph));
        fs.writeFileSync(path.join(outDir, 'world.json'), JSON.stringify(world));
      } catch {
        /* read-only repos are fine */
      }
      return { graph, world };
    } finally {
      state.analyzing = false;
    }
  };

  interface Traveller { id: string; name: string; avatar: string; x: number; y: number; z: number; voyage?: string; inside?: string; ts: number }
  const presence = new Map<string, Traveller>();
  const presenceClients = new Set<http.ServerResponse>();
  const broadcastPresence = () => {
    const now = Date.now();
    for (const [id, t] of presence) if (now - t.ts > 15000) presence.delete(id);
    const payload = `event: presence\ndata: ${JSON.stringify([...presence.values()])}\n\n`;
    for (const c of presenceClients) c.write(payload);
  };
  setInterval(broadcastPresence, 5000).unref();

  const json = (res: http.ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const p = url.pathname;
    try {
      if (p === '/api/state') return json(res, 200, { root: state.root, ready: !!state.world, analyzing: state.analyzing, log: state.log, name: state.world?.name });
      if (p === '/api/world') {
        if (!state.world) return json(res, 404, { error: 'no world yet' });
        return json(res, 200, { graph: state.graph, world: state.world, root: state.root });
      }
      if (p === '/api/analyze') {
        let target = url.searchParams.get('path') || state.root || opts.root;
        if (!target) return json(res, 400, { error: 'path required' });
        if (target === 'self') target = selfRoot();
        const expanded = target.replace(/^~(?=$|\/)/, process.env.HOME ?? '');
        const here = path.dirname(fileURLToPath(import.meta.url));
        const candidates = [path.resolve(expanded), path.resolve(process.cwd(), '../..', expanded), path.resolve(here, '../../../..', expanded), path.resolve(here, '../../..', expanded)];
        const abs = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isDirectory()) ?? candidates[0];
        if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return json(res, 400, { error: `not a directory: ${abs}` });
        if (state.analyzing) return json(res, 409, { error: 'analysis already running' });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'access-control-allow-origin': '*' });
        const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        send('progress', { message: 'Connecting repository...' });
        try {
          const ai = url.searchParams.get('ai') === '1' || !!opts.ai;
          const result = await runAnalysis(abs, ai, (m) => send('progress', { message: m }));
          send('done', { ...result, root: abs });
        } catch (e) {
          send('error', { message: (e as Error).message, stack: (e as Error).stack });
        }
        return res.end();
      }
      // ---- presence: lightweight multiplayer (everyone connected to this engine sees each other)
      if (p === '/api/presence' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        try {
          const j = JSON.parse(body);
          if (typeof j.id === 'string' && j.id.length < 40) {
            presence.set(j.id, { id: j.id, name: String(j.name ?? 'Traveller').slice(0, 24), avatar: String(j.avatar ?? '🧭').slice(0, 4), x: Number(j.x) || 0, y: Number(j.y) || 0, z: Number(j.z) || 0, voyage: j.voyage ? String(j.voyage).slice(0, 80) : undefined, inside: j.inside ? String(j.inside).slice(0, 80) : undefined, ts: Date.now() });
            broadcastPresence();
          }
        } catch { /* ignore */ }
        return json(res, 200, { ok: true, travellers: presence.size });
      }
      if (p === '/api/presence/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        presenceClients.add(res);
        res.write(`event: presence\ndata: ${JSON.stringify([...presence.values()])}\n\n`);
        req.on('close', () => presenceClients.delete(res));
        return;
      }
      if (p === '/api/ask' && req.method === 'POST') {
        if (!state.graph || !state.world) return json(res, 404, { error: 'no world loaded' });
        let body = '';
        for await (const chunk of req) body += chunk;
        let question = '';
        try { question = String(JSON.parse(body).question ?? ''); } catch { /* ignore */ }
        if (!question) return json(res, 400, { error: 'question required' });
        try {
          const { askWorld } = await import('../voyage/ask.js');
          return json(res, 200, await askWorld(state.graph, state.world, question));
        } catch (e) {
          return json(res, 200, { error: (e as Error).message });
        }
      }
      if (p === '/api/source' || p === '/api/doc') {
        if (!state.root) return json(res, 404, { error: 'no repository loaded' });
        const file = url.searchParams.get('file') ?? '';
        const abs = path.resolve(state.root, file);
        if (!abs.startsWith(state.root + path.sep) && abs !== state.root) return json(res, 403, { error: 'outside repository' });
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return json(res, 404, { error: 'file not found' });
        const stat = fs.statSync(abs);
        if (stat.size > 2_000_000) return json(res, 413, { error: 'file too large' });
        if (/\.pdf$/i.test(abs)) {
          res.writeHead(200, { 'content-type': 'application/pdf' });
          return fs.createReadStream(abs).pipe(res);
        }
        const text = fs.readFileSync(abs, 'utf8');
        if (p === '/api/doc') return json(res, 200, { file, text });
        const lines = text.split(/\r?\n/);
        const from = Math.max(1, Number(url.searchParams.get('from') ?? 1));
        const to = Math.min(lines.length, Number(url.searchParams.get('to') ?? lines.length));
        const ctx = Number(url.searchParams.get('context') ?? 0);
        const start = Math.max(1, from - ctx);
        const end = Math.min(lines.length, to + ctx);
        return json(res, 200, { file, from: start, to: end, total: lines.length, highlight: [from, to], lines: lines.slice(start - 1, end) });
      }
      // static viewer
      if (!viewerDir) {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<html><body style="font-family:system-ui;background:#0b0f19;color:#dfe6ee;padding:40px"><h1>Code.Voyage engine is running</h1><p>The viewer has not been built. Run <code>pnpm --filter @code-voyage/viewer build</code>, or start the viewer dev server with <code>pnpm dev</code> (it proxies /api to this server).</p><p>API: <a href="/api/state" style="color:#8ab4ff">/api/state</a> · <a href="/api/world" style="color:#8ab4ff">/api/world</a></p></body></html>`);
      }
      let filePath = path.join(viewerDir, p === '/' ? 'index.html' : p);
      if (!filePath.startsWith(viewerDir)) filePath = path.join(viewerDir, 'index.html');
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) filePath = path.join(viewerDir, 'index.html');
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
      fs.createReadStream(filePath).pipe(res);
    } catch (e) {
      json(res, 500, { error: (e as Error).message });
    }
  });

  // listen; if the port is taken (e.g. another voyage engine), fall back to the next free one
  let bound = port;
  for (let attempt = 0; attempt < 10; attempt++) {
    const ok = await new Promise<boolean>((resolve) => {
      const onErr = (e: NodeJS.ErrnoException) => { server.off('listening', onOk); resolve(e.code === 'EADDRINUSE' ? false : Promise.reject(e) as never); };
      const onOk = () => { server.off('error', onErr); resolve(true); };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(bound, '127.0.0.1');
    });
    if (ok) break;
    console.log(`  port ${bound} is in use — trying ${bound + 1}`);
    bound++;
  }
  const urlStr = `http://localhost:${bound}`;
  console.log(`\n  ⛵ CODE.VOYAGE  ▸ ${urlStr}${viewerDir ? '' : '  (viewer not built — use pnpm dev for the UI)'}\n`);
  if (opts.root) {
    console.log(`  charting ${path.resolve(opts.root)} ...`);
    runAnalysis(opts.root, !!opts.ai, (m) => console.log('  · ' + m))
      .then(({ world }) => console.log(`  world ready: ${world.stats.districts} districts, ${world.stats.buildings} buildings, ${world.stats.roads} routes, ${world.stats.isolated} lonely island(s)\n`))
      .catch((e) => console.error('  analysis failed:', e));
  }
  if (opts.open) {
    const { exec } = await import('node:child_process');
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    exec(`${cmd} ${urlStr}`);
  }
  return server;
}
