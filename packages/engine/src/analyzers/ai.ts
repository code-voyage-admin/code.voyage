/**
 * Optional AI refinement (Anthropic SDK). Deterministic analysis stays the source of truth;
 * Claude only refines *semantics*: domain classification, human-friendly names, one-line
 * descriptions and document-to-service association. Enabled with `--ai` and requires
 * ANTHROPIC_API_KEY (or an `ant auth login` profile).
 */
import type { GraphBuilder } from '../graph/builder.js';

interface Suggestion {
  id: string;
  domain?: string;
  displayName?: string;
  description?: string;
}

export async function refineWithAI(g: GraphBuilder): Promise<void> {
  let Anthropic: any;
  try {
    Anthropic = (await import('@anthropic-ai/sdk')).default;
  } catch {
    throw new Error('@anthropic-ai/sdk not installed');
  }
  const client = new Anthropic();
  const services = [...g.nodesOfKind('service'), ...g.nodesOfKind('database'), ...g.nodesOfKind('broker')];
  if (!services.length) return;
  const summary = services.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.serviceKind,
    currentDomain: s.domain,
    path: s.path,
    endpoints: g.edgesFrom(s.id, 'HAS_ENDPOINT').slice(0, 15).map((e) => g.getNode(e.to)?.name),
    modules: g.children(s.id, 'module').slice(0, 15).map((m) => m.name),
    dependsOn: g.edgesFrom(s.id, 'DEPENDS_ON').map((e) => g.getNode(e.to)?.name),
    deps: (s.meta.deps as string[] | undefined)?.slice(0, 20),
    description: s.description,
  }));
  const domains = [...new Set(services.map((s) => s.domain).filter(Boolean))];

  const prompt = `You are classifying software components for an architecture visualization tool.
Below is a JSON array of services/infrastructure discovered in one repository.
For each item return: id, domain (a short business-domain name like "Payment", "KYC", "Card", "Account", "Risk", "Notification", "Frontend", "Infrastructure" — reuse existing names when they fit: ${JSON.stringify(domains)}), displayName (a clean human-readable name, e.g. "Payment Processing" for "payment-processing-v2-core"), and description (one sentence: what this component does, based ONLY on the evidence given).
Answer with a JSON array only, no prose.

${JSON.stringify(summary, null, 1)}`;

  const response = await client.beta.messages.create({
    model: 'claude-opus-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: prompt }],
  } as any);

  if (response.stop_reason === 'refusal') throw new Error('model declined the classification request');
  const text = response.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const jsonText = text.slice(text.indexOf('['), text.lastIndexOf(']') + 1);
  let suggestions: Suggestion[] = [];
  try {
    suggestions = JSON.parse(jsonText);
  } catch {
    throw new Error('could not parse AI response');
  }
  for (const s of suggestions) {
    const node = g.getNode(s.id);
    if (!node) continue;
    if (s.displayName) node.displayName = s.displayName;
    if (s.description) node.description = s.description;
    if (s.domain && node.kind === 'service' && node.domain !== s.domain) {
      // move to the suggested domain
      const oldDomain = g.edgesTo(node.id, 'CONTAINS')[0];
      if (oldDomain) g.edges.delete([...g.edges.entries()].find(([, e]) => e === oldDomain)![0]);
      const id = `domain:${s.domain.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      if (!g.getNode(id)) {
        g.addNode({ id, kind: 'domain', name: s.domain, displayName: s.domain });
        g.contains('system', id);
      }
      g.contains(id, node.id);
      node.domain = s.domain;
      node.meta.domainSource = 'ai';
    }
  }
  // drop empty domains
  for (const d of g.nodesOfKind('domain')) {
    if (g.children(d.id).length === 0) {
      g.nodes.delete(d.id);
      for (const [k, e] of g.edges) if (e.to === d.id || e.from === d.id) g.edges.delete(k);
    }
  }
}
