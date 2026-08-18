import type { KnowledgeGraph, World } from './types';

export interface WorldPayload { graph: KnowledgeGraph; world: World; root: string }

export async function getState(): Promise<{ root?: string; ready: boolean; analyzing: boolean; log: string[]; name?: string }> {
  const r = await fetch('/api/state');
  if (!r.ok) throw new Error('engine not reachable');
  return r.json();
}
export async function getWorld(): Promise<WorldPayload> {
  const r = await fetch('/api/world');
  if (!r.ok) throw new Error((await r.json()).error ?? 'no world');
  return r.json();
}
export function analyze(path: string, ai: boolean, onProgress: (m: string) => void): Promise<WorldPayload> {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/analyze?path=${encodeURIComponent(path)}&ai=${ai ? 1 : 0}`);
    es.addEventListener('progress', (e) => onProgress(JSON.parse((e as MessageEvent).data).message));
    es.addEventListener('done', (e) => { es.close(); resolve(JSON.parse((e as MessageEvent).data)); });
    es.addEventListener('error', (e) => {
      es.close();
      const data = (e as MessageEvent).data;
      reject(new Error(data ? JSON.parse(data).message : 'analysis failed or engine unreachable (is `voyage serve` running?)'));
    });
  });
}
export async function getSource(file: string, from?: number, to?: number, context = 6) {
  const q = new URLSearchParams({ file, context: String(context) });
  if (from) q.set('from', String(from));
  if (to) q.set('to', String(to));
  const r = await fetch(`/api/source?${q}`);
  if (!r.ok) throw new Error((await r.json()).error ?? 'cannot read source');
  return r.json() as Promise<{ file: string; from: number; to: number; total: number; highlight: [number, number]; lines: string[] }>;
}
export async function getDoc(file: string) {
  const r = await fetch(`/api/doc?file=${encodeURIComponent(file)}`);
  if (!r.ok) throw new Error((await r.json()).error ?? 'cannot read document');
  return r.json() as Promise<{ file: string; text: string }>;
}
