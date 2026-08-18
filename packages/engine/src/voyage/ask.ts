/**
 * AI fallback for "Ask the World". Sends only a compact, secret-free summary of the world
 * (names, kinds, routes, voyages — never source code, config values or example data) to Claude
 * and asks for a short spatial answer plus target ids. Requires ANTHROPIC_API_KEY / `ant auth login`.
 */
import type { KnowledgeGraph } from '../graph/types.js';
import type { World } from '../world/types.js';

const SECRET_RE = /(password|secret|token|api[_-]?key|private[_-]?key|authorization|card[_-]?number|cvv|pan)/i;

export async function askWorld(graph: KnowledgeGraph, world: World, question: string): Promise<{ answer?: string; targets?: { kind: string; id: string }[]; error?: string }> {
  let Anthropic: any;
  try {
    Anthropic = (await import('@anthropic-ai/sdk')).default;
  } catch {
    return { error: 'AI not available (@anthropic-ai/sdk missing)' };
  }
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN && !process.env.HOME) return { error: 'AI not configured' };
  const client = new Anthropic();
  const b = (id: string) => world.buildings.find((x) => x.id === id)?.name ?? id;
  const summary = {
    world: world.name,
    districts: world.districts.map((d) => ({ name: d.name, buildings: d.buildingIds.map(b) })),
    buildings: world.buildings.map((x) => ({ id: x.id, name: x.name, kind: x.kind, status: x.status, endpoints: x.doors.slice(0, 12).map((d) => d.label), tables: x.halls.map((h) => h.name), topics: x.topics.map((t) => t.name), blueprints: x.blueprints.map((d) => d.title), modules: x.floors.map((f) => f.name) })),
    routes: world.roads.map((r) => ({ from: b(r.from), to: b(r.to), label: r.label, protocol: r.protocol })),
    voyages: world.voyages.map((v) => ({ id: v.id, name: v.name, origin: v.origin.label, destination: v.destination, stops: v.steps.map((s) => `${s.title}: ${s.operation}`), fields: v.fields.filter((f) => !SECRET_RE.test(f.name)).map((f) => ({ name: f.name, created: f.events.find((e) => e.kind === 'created') ? v.steps[f.events.find((e) => e.kind === 'created')!.step].title : undefined, stored: f.events.filter((e) => e.kind === 'stored').map((e) => e.detail) })) })),
  };
  const prompt = `You are "Ask the World" inside Code.Voyage, a tool that shows a software system as an explorable world (districts = domains, buildings = services, routes = dependencies, voyages = business flows).
Answer the user's question in at most two sentences using ONLY the world summary below (say so if it does not contain the answer). Then list up to 3 targets to teleport to as JSON.
Return exactly this JSON and nothing else: {"answer": "...", "targets": [{"kind": "building"|"voyage", "id": "<id from the summary>"}]}

QUESTION: ${question}

WORLD SUMMARY (JSON): ${JSON.stringify(summary)}`;
  const response = await client.beta.messages.create({
    model: 'claude-opus-5',
    max_tokens: 800,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: prompt }],
  } as any);
  if (response.stop_reason === 'refusal') return { error: 'the model declined' };
  const text = response.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
  try {
    const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    return { answer: String(j.answer ?? ''), targets: Array.isArray(j.targets) ? j.targets : [] };
  } catch {
    return { answer: text.slice(0, 400) };
  }
}
