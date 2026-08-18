import type {
  EdgeKind,
  GraphEdge,
  GraphNode,
  KnowledgeGraph,
  NodeKind,
  Protocol,
} from './types.js';

export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** payment-processing-v2-core -> Payment Processing V2 Core */
export function humanize(name: string): string {
  const base = name
    .replace(/\.[a-z]+$/i, '')
    .replace(/[-_./]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  const KNOWN: Record<string, string> = { rabbitmq: 'RabbitMQ', postgresql: 'PostgreSQL', postgres: 'PostgreSQL', mysql: 'MySQL', mongodb: 'MongoDB', graphql: 'GraphQL', grpc: 'gRPC', oauth: 'OAuth', kafka: 'Kafka', redis: 'Redis', nats: 'NATS', sqs: 'SQS', api: 'API', db: 'DB', kyc: 'KYC', kyb: 'KYB', aml: 'AML', sdk: 'SDK', ui: 'UI', ws: 'WS', id: 'ID', url: 'URL', http: 'HTTP', json: 'JSON', iam: 'IAM', sms: 'SMS' };
  return base
    .split(/\s+/)
    .map((w) => KNOWN[w.toLowerCase()] ?? w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export class GraphBuilder {
  nodes = new Map<string, GraphNode>();
  edges = new Map<string, GraphEdge>();
  warnings: string[] = [];
  private edgeCounter = 0;

  constructor(public systemName: string, public root: string) {
    this.addNode({ id: 'system', kind: 'system', name: systemName, path: '.' });
  }

  addNode(n: Partial<GraphNode> & { id: string; kind: NodeKind; name: string }): GraphNode {
    const existing = this.nodes.get(n.id);
    if (existing) {
      // merge non-destructively
      Object.assign(existing.meta, n.meta ?? {});
      if (n.description && !existing.description) existing.description = n.description;
      if (n.source && !existing.source) existing.source = n.source;
      if (n.serviceKind && !existing.serviceKind) existing.serviceKind = n.serviceKind;
      if (n.tags) for (const t of n.tags) if (!existing.tags.includes(t)) existing.tags.push(t);
      return existing;
    }
    const node: GraphNode = {
      id: n.id,
      kind: n.kind,
      name: n.name,
      displayName: n.displayName ?? humanize(n.name),
      description: n.description,
      path: n.path,
      source: n.source,
      serviceKind: n.serviceKind,
      domain: n.domain,
      status: n.status ?? 'ok',
      tags: n.tags ?? [],
      meta: n.meta ?? {},
    };
    this.nodes.set(node.id, node);
    return node;
  }

  getNode(id: string): GraphNode | undefined {
    return this.nodes.get(id);
  }

  addEdge(
    kind: EdgeKind,
    from: string,
    to: string,
    opts: { protocol?: Protocol; meta?: GraphEdge['meta']; id?: string } = {},
  ): GraphEdge | undefined {
    if (!this.nodes.has(from) || !this.nodes.has(to)) {
      this.warnings.push(`edge ${kind} ${from} -> ${to} skipped: missing node`);
      return undefined;
    }
    if (from === to && kind !== 'CALLS') return undefined;
    // dedupe: same kind/from/to/protocol/method/endpoint/topic
    const key =
      opts.id ??
      `${kind}|${from}|${to}|${opts.protocol ?? ''}|${opts.meta?.method ?? ''}|${opts.meta?.endpoint ?? ''}|${opts.meta?.topic ?? ''}`;
    const existing = this.edges.get(key);
    if (existing) {
      // keep the strongest evidence
      const c1 = existing.meta.confidence ?? 0.5;
      const c2 = opts.meta?.confidence ?? 0.5;
      if (c2 > c1) existing.meta = { ...existing.meta, ...opts.meta };
      return existing;
    }
    const edge: GraphEdge = {
      id: `e${++this.edgeCounter}`,
      kind,
      from,
      to,
      protocol: opts.protocol,
      meta: opts.meta ?? {},
    };
    this.edges.set(key, edge);
    return edge;
  }

  contains(parent: string, child: string) {
    return this.addEdge('CONTAINS', parent, child);
  }

  edgesFrom(id: string, kind?: EdgeKind): GraphEdge[] {
    return [...this.edges.values()].filter((e) => e.from === id && (!kind || e.kind === kind));
  }
  edgesTo(id: string, kind?: EdgeKind): GraphEdge[] {
    return [...this.edges.values()].filter((e) => e.to === id && (!kind || e.kind === kind));
  }
  nodesOfKind(kind: NodeKind): GraphNode[] {
    return [...this.nodes.values()].filter((n) => n.kind === kind);
  }
  children(id: string, kind?: NodeKind): GraphNode[] {
    return this.edgesFrom(id, 'CONTAINS')
      .map((e) => this.nodes.get(e.to)!)
      .filter((n) => n && (!kind || n.kind === kind));
  }
  parentOf(id: string): GraphNode | undefined {
    const e = this.edgesTo(id, 'CONTAINS')[0];
    return e ? this.nodes.get(e.from) : undefined;
  }
  /** Walk CONTAINS upwards until a service-level node is found. */
  serviceOf(id: string): GraphNode | undefined {
    let cur = this.nodes.get(id);
    let guard = 0;
    while (cur && guard++ < 50) {
      if (cur.kind === 'service' || cur.kind === 'database' || cur.kind === 'broker' || cur.kind === 'external') return cur;
      cur = this.parentOf(cur.id);
    }
    return undefined;
  }

  toGraph(): KnowledgeGraph {
    const nodes = [...this.nodes.values()];
    const edges = [...this.edges.values()];
    const stats: Record<string, number> = {};
    for (const n of nodes) stats[`nodes.${n.kind}`] = (stats[`nodes.${n.kind}`] ?? 0) + 1;
    for (const e of edges) stats[`edges.${e.kind}`] = (stats[`edges.${e.kind}`] ?? 0) + 1;
    return {
      version: '0.2',
      system: { id: 'system', name: this.systemName, root: this.root },
      generatedAt: new Date().toISOString(),
      nodes,
      edges,
      stats,
      warnings: this.warnings,
    };
  }
}
