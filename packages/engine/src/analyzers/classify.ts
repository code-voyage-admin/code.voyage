/**
 * Semantic classification. Deterministic heuristics first; an optional AI pass
 * (Anthropic API) can refine domain names and display names when enabled.
 */
import type { ServiceKind } from '../graph/types.js';

export const DOMAIN_KEYWORDS: { domain: string; words: RegExp; weight?: number }[] = [
  { domain: 'Payment', words: /\b(payment|payments|pay|payout|refund|settle|settlement|ledger|transaction|txn|acquir|checkout|invoice|billing|charge|fee|clearing|reconcil)/i },
  { domain: 'KYC', words: /\b(kyc|kyb|aml|identity|verification|verify|onboarding|compliance|sanction|screening|document-check|idv)/i },
  { domain: 'Card', words: /\b(card|cards|issuing|issuer|pan|tokeniz|3ds|emv|virtual-card)/i },
  { domain: 'Account', words: /\b(account|accounts|user|users|customer|customers|auth|authn|authz|login|oauth|session|profile|member|tenant|iam|wallet|balance)/i },
  { domain: 'Risk', words: /\b(risk|fraud|scoring|score|rule-engine|limits|velocity|anomaly)/i },
  { domain: 'Notification', words: /\b(notification|notify|email|sms|push|webhook|messaging|mailer|alert)/i },
  { domain: 'Order', words: /\b(order|orders|cart|catalog|product|inventory|shipping|fulfil|merchant|store)/i },
  { domain: 'Reporting', words: /\b(report|reporting|analytics|metrics|dashboard|bi|statement|export|audit)/i },
  { domain: 'Frontend', words: /\b(web|webapp|frontend|front-end|ui|portal|dashboard-ui|console|mobile|app|client|site|www|storefront)/i, weight: 0.8 },
  { domain: 'Infrastructure', words: /\b(gateway|proxy|bff|infra|infrastructure|platform|common|shared|core|config|scheduler|cron|worker|jobs|queue|kafka|rabbit|postgres|mysql|mongo|redis|db|database|storage|cache|search|elastic|logging|monitoring|auth-proxy|nginx|discovery|eureka|consul|registry|admin|tracing|zipkin|actuator)/i, weight: 0.7 },
];

export function classifyDomain(name: string, hints: string[] = []): { domain: string; confidence: number } {
  const text = [name, ...hints].join(' ').toLowerCase().replace(/[-_./]+/g, ' ');
  let best: { domain: string; confidence: number } | undefined;
  for (const d of DOMAIN_KEYWORDS) {
    const nameHit = d.words.test(name.toLowerCase().replace(/[-_./]+/g, ' '));
    const hitCount = (text.match(new RegExp(d.words.source, 'gi')) ?? []).length;
    if (!nameHit && hitCount === 0) continue;
    if (!nameHit && (d.domain === 'Frontend' || d.domain === 'Infrastructure')) continue; // structural words (web, config, core…) are not business evidence
    const conf = Math.min(1, (nameHit ? 0.7 : 0.2) + hitCount * 0.05) * (d.weight ?? 1);
    if (!best || conf > best.confidence) best = { domain: d.domain, confidence: conf };
  }
  return best ?? { domain: 'General', confidence: 0.2 };
}

export interface ServiceSignals {
  name: string;
  npmDeps: string[];
  pyDeps: string[];
  goDeps: string[];
  javaDeps: string[];
  endpoints: number;
  consumes: number;
  produces: number;
  httpCalls: number;
  hasIndexHtml: boolean;
  hasMain: boolean;
  capabilities: Set<string>;
  configKind?: string;
  dir?: string;
  usesDb?: boolean;
}

export function classifyServiceKind(s: ServiceSignals): ServiceKind {
  if (s.configKind && ['backend', 'engine', 'worker', 'frontend', 'gateway', 'library', 'database', 'broker', 'external'].includes(s.configKind)) return s.configKind as ServiceKind;
  const deps = [...s.npmDeps, ...s.pyDeps, ...s.goDeps, ...s.javaDeps].map((d) => d.toLowerCase());
  const has = (re: RegExp) => deps.some((d) => re.test(d));
  const n = s.name.toLowerCase();
  if (/(^|[-_])(gateway|proxy|bff|edge|ingress|api-gw|apigw|gw)([-_]|$)/.test(n) || has(/^(http-proxy-middleware|http-proxy|express-gateway|@nestjs\/gateway|fast-gateway|kong)$/) || (has(/spring-cloud-starter-gateway|spring-cloud-gateway|zuul/) && !/(service|svc|api|engine|worker)$/.test(n))) return 'gateway';
  if (has(/^(react|react-dom|vue|next|nuxt|@angular\/core|svelte|@sveltejs\/kit|solid-js|preact|react-native|expo|flutter|vite)$/) || s.hasIndexHtml) {
    if (!has(/^(express|fastify|koa|@nestjs\/core)$/) || /web|app|ui|portal|frontend|admin|console|dashboard/.test(n)) return 'frontend';
  }
  if (/engine|processor|processing|worker|consumer|job|jobs|batch|scheduler|cron|reconcil|settlement|scoring|risk|matcher|pipeline|etl|indexer/.test(n)) {
    return s.endpoints > 0 && !/engine|processor|risk|scoring/.test(n) ? 'backend' : 'engine';
  }
  if (s.endpoints === 0 && (s.consumes > 0 || s.produces > 0)) return 'worker';
  const inLibDir = /^(packages|libs|lib|shared|common)\//.test(s.dir ?? '');
  if (s.endpoints === 0 && s.httpCalls === 0 && s.consumes === 0 && s.produces === 0 && !s.usesDb && !s.capabilities.has('http-server') && (inLibDir || !s.hasMain) && (inLibDir || /^(lib|libs|common|shared|core|utils|types|sdk|proto|contracts|models|schema|ui-kit|design-system)/.test(n) || /-(lib|common|shared|core|utils|types|sdk|kit)$/.test(n))) return 'library';
  return 'backend';
}

/** Blueprint / document type from a file name or title. */
export function classifyDocType(nameOrTitle: string): string {
  const n = nameOrTitle.toLowerCase();
  if (/readme/.test(n)) return 'readme';
  if (/openapi|swagger|api[-_ .]?spec|api\.md|apis?[-_ ]?doc|endpoints/.test(n)) return 'api';
  if (/schema|erd|data[-_ ]?model|database|db[-_ ]/.test(n)) return 'schema';
  if (/architecture|arch|design|hld|lld|system[-_ ]?design|adr|decision/.test(n)) return 'architecture';
  if (/prd|requirement|spec(?:ification)?|user[-_ ]?stor|feature/.test(n)) return 'requirement';
  if (/runbook|playbook|oncall|on-call|operations|ops|deploy|incident|sre/.test(n)) return 'runbook';
  if (/contribut|guide|handbook|howto|how-to|setup|getting[-_ ]?started|onboarding/.test(n)) return 'guide';
  if (/changelog|release|history/.test(n)) return 'changelog';
  return 'other';
}
