/**
 * API-gateway route tables (Spring Cloud Gateway application.yml today; the shape is generic enough
 * for Kong / Traefik / Envoy style tables later). A route is: incoming path prefix → downstream service,
 * with an optional strip of the leading segments.
 *
 *   spring.cloud.gateway[.server.webflux].routes:
 *     - id: customers-service
 *       uri: lb://customers-service
 *       predicates: [ Path=/api/customer/** ]
 *       filters:    [ StripPrefix=2 ]
 */
import YAML from 'yaml';

export interface GatewayRoute {
  id: string;
  /** downstream host / service name (lb://customers-service → customers-service; http://x:8080 → x) */
  target: string;
  targetUrl: string;
  /** incoming prefix without the trailing wildcard, e.g. /api/customer */
  prefix: string;
  /** number of leading path segments removed before forwarding (StripPrefix=n) */
  strip: number;
  /** RewritePath filter, if any: [regex, replacement] */
  rewrite?: [string, string];
  file: string;
  line: number;
}

export function parseGatewayRoutes(file: string, text: string): GatewayRoute[] {
  if (!/gateway/i.test(text) || !/routes\s*:/.test(text)) return [];
  const out: GatewayRoute[] = [];
  let docs: any[] = [];
  try {
    docs = YAML.parseAllDocuments(text).map((d) => d.toJS()).filter(Boolean);
  } catch {
    return out;
  }
  const lines = text.split(/\r?\n/);
  const lineOf = (id: string) => {
    const i = lines.findIndex((l) => new RegExp(`^\\s*-?\\s*id\\s*:\\s*['"]?${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*$`).test(l));
    return i >= 0 ? i + 1 : 1;
  };
  for (const doc of docs) {
    const gw = doc?.spring?.cloud?.gateway;
    const routes: any[] = gw?.routes ?? gw?.server?.webflux?.routes ?? gw?.server?.webmvc?.routes ?? [];
    for (const r of routes) {
      if (!r || typeof r !== 'object' || !r.uri) continue;
      const uri = String(r.uri);
      const host = uri.match(/^(?:lb|https?|ws|wss):\/\/([^/:?#]+)/i)?.[1];
      if (!host) continue;
      const preds: string[] = (Array.isArray(r.predicates) ? r.predicates : []).map((p: any) => (typeof p === 'string' ? p : p?.name && p?.args ? `${p.name}=${Object.values(p.args).join(',')}` : ''));
      const pathPred = preds.map((p) => p.match(/^Path\s*=\s*(.+)$/i)?.[1]).find(Boolean);
      const paths = pathPred ? pathPred.split(',').map((x) => x.trim()) : ['/**'];
      const filters: string[] = (Array.isArray(r.filters) ? r.filters : []).map((f: any) => (typeof f === 'string' ? f : f?.name ? `${f.name}=${f.args ? Object.values(f.args).join(',') : ''}` : ''));
      const strip = Number(filters.map((f) => f.match(/^StripPrefix\s*=\s*(\d+)/i)?.[1]).find(Boolean) ?? 0);
      const rw = filters.map((f) => f.match(/^RewritePath\s*=\s*([^,]+)\s*,\s*(.+)$/i)).find(Boolean);
      for (const p of paths) {
        const prefix = p.replace(/\/?\*\*$/, '').replace(/\/\{[^}]*\}$/, '').replace(/\/$/, '') || '/';
        out.push({ id: String(r.id ?? host), target: host, targetUrl: uri.replace(/^lb:\/\//, 'http://'), prefix: prefix.startsWith('/') ? prefix : '/' + prefix, strip, rewrite: rw ? [rw[1].trim(), rw[2].trim()] : undefined, file, line: lineOf(String(r.id ?? '')) });
      }
    }
  }
  return out;
}

/** Path a downstream endpoint is reachable at through the gateway (undefined if the route cannot expose it). */
export function gatewayPathFor(route: GatewayRoute, downstreamPath: string): string | undefined {
  const dp = downstreamPath.startsWith('/') ? downstreamPath : '/' + downstreamPath;
  if (route.rewrite) {
    // RewritePath=/api/(?<segment>.*), /$\{segment} — invert only the common "strip a fixed prefix" form
    const m = route.rewrite[0].match(/^\/?([\w/-]+)\/\(\?<\w+>\.\*\)$/);
    if (m) return `/${m[1]}${dp}`.replace(/\/+/g, '/');
    return undefined;
  }
  if (route.strip > 0) {
    const prefixSegs = route.prefix.split('/').filter(Boolean);
    if (prefixSegs.length !== route.strip) return undefined; // e.g. Path=/api/** StripPrefix=2 — cannot know the second segment
    return `${route.prefix}${dp}`.replace(/\/+/g, '/');
  }
  return dp.startsWith(route.prefix + '/') || dp === route.prefix ? dp : undefined;
}
