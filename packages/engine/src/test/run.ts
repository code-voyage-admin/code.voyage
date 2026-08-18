/**
 * Regression tests against examples/sample-world. Run: pnpm test
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeRepository } from '../analyzers/analyze.js';
import { mapWorld } from '../world/mapper.js';
import type { KnowledgeGraph } from '../graph/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const demo = path.resolve(here, '../../../../examples/sample-world');

let failed = 0;
let passed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`);
  }
}

const g: KnowledgeGraph = await analyzeRepository(demo);
const w = mapWorld(g);
const node = (id: string) => g.nodes.find((n) => n.id === id);
const edges = (from: string, to?: string, kind = 'DEPENDS_ON') => g.edges.filter((e) => e.kind === kind && e.from === from && (!to || e.to === to));
const byName = (n: string) => g.nodes.find((x) => x.kind === 'service' && x.name === n);

console.log('\nDiscovery');
check('finds all 11 code services (10 services + common lib)', g.nodes.filter((n) => n.kind === 'service').length === 11, g.nodes.filter((n) => n.kind === 'service').map((n) => n.name));
check('finds databases from compose (payment-db, ledger-db, kyc-db, card-db, redis)', ['db:payment-db', 'db:ledger-db', 'db:kyc-db', 'db:card-db', 'db:redis'].every((id) => node(id)));
check('finds brokers (kafka, rabbitmq)', node('broker:kafka') && node('broker:rabbitmq'));
check('config name is used as system name', g.system.name === 'Sample');

console.log('\nClassification (World Grammar)');
check('api-gateway is a gateway', byName('api-gateway')?.serviceKind === 'gateway');
check('risk-engine is an engine', byName('risk-engine')?.serviceKind === 'engine');
check('web-app is a frontend', byName('web-app')?.serviceKind === 'frontend');
check('common is a library', byName('common')?.serviceKind === 'library');
check('ledger-service is a worker (kafka consumer, no endpoints)', byName('ledger-service')?.serviceKind === 'worker');
check('payment-service is in Payment domain (config override)', byName('payment-service')?.domain === 'Payment');
check('kyc-service is in KYC domain', byName('kyc-service')?.domain === 'KYC');
check('old-refund-service is ISOLATED', byName('old-refund-service')?.status === 'isolated');
check('payment-db lands in Payment district (owner domain)', node('db:payment-db')?.domain === 'Payment');

console.log('\nEndpoints (Doors)');
const payEps = edges('svc:payment-service', undefined, 'HAS_ENDPOINT').map((e) => node(e.to)!.name);
check('payment-service has POST /payments (mounted router)', payEps.includes('POST /payments'), payEps);
check('payment-service has POST /payments/{id}/capture merged with OpenAPI', payEps.some((p) => /capture/.test(p)));
check('router mounts merge with OpenAPI (no duplicate unmounted routes)', !payEps.includes('POST /'), payEps);
const capture = g.nodes.find((n) => n.kind === 'endpoint' && /POST \/payments\/(\{id\}|:id)\/capture/.test(n.name));
check('OpenAPI enriches endpoint output schema', capture?.meta.output === 'Payment', capture?.meta);
check('kyc-service (python fastapi) has POST /kyc/verifications', edges('svc:kyc-service', undefined, 'HAS_ENDPOINT').some((e) => node(e.to)!.name === 'POST /kyc/verifications'));
check('card-service (go gin) has POST /cards/:id/freeze', edges('svc:card-service', undefined, 'HAS_ENDPOINT').some((e) => node(e.to)!.name === 'POST /cards/:id/freeze'));

console.log('\nConnections (Roads)');
const payRisk = edges('svc:payment-service', 'svc:risk-engine')[0];
check('payment → risk REST road via axios baseURL env', payRisk?.protocol === 'REST' && payRisk.meta.endpoint === '/risk/check', payRisk?.meta);
check('payment → risk resolves the endpoint node', !!payRisk?.meta.endpointId);
check('payment → kafka railway with topic payment.created', edges('svc:payment-service', 'broker:kafka').some((e) => e.protocol === 'KAFKA' && e.meta.topic === 'payment.created'));
check('ledger consumes payment.created (CONSUMES edge)', g.edges.some((e) => e.kind === 'CONSUMES' && e.to === 'svc:ledger-service' && e.meta.topic === 'payment.created'));
check('payment → rabbitmq logistics route (sendToQueue notifications)', edges('svc:payment-service', 'broker:rabbitmq').some((e) => e.protocol === 'RABBITMQ'));
check('notification consumes rabbitmq queue', g.edges.some((e) => e.kind === 'CONSUMES' && e.to === 'svc:notification-service'));
check('payment → payment-db pipe with tables', edges('svc:payment-service', 'db:payment-db').some((e) => e.protocol === 'DB' && (e.meta.tables as string[]).includes('payments')));
check('gateway → payment via proxy middleware', edges('svc:api-gateway', 'svc:payment-service').some((e) => e.meta.method === 'PROXY'));
check('web-app → api-gateway (compose env resolves VITE_API_URL)', edges('svc:web-app', 'svc:api-gateway').length > 0);
check('payment → Stripe external (SDK)', edges('svc:payment-service').some((e) => e.protocol === 'EXTERNAL' && node(e.to)?.displayName === 'Stripe'));
check('kyc → Veriff external (httpx literal URL, named via config)', edges('svc:kyc-service').some((e) => e.protocol === 'EXTERNAL' && node(e.to)?.displayName === 'Veriff'));
check('payment → common internal import (workspace package)', edges('svc:payment-service', 'svc:common').some((e) => e.protocol === 'INTERNAL'));
check('risk → redis pipe', edges('svc:risk-engine', 'db:redis').length > 0);
check('old-refund-service has no roads', edges('svc:old-refund-service').length === 0 && g.edges.filter((e) => e.kind === 'DEPENDS_ON' && e.to === 'svc:old-refund-service').length === 0);

console.log('\nStorage & objects');
const payTables = g.edges.filter((e) => e.kind === 'HAS_TABLE' && e.from === 'db:payment-db').map((e) => node(e.to)!.name).sort();
check('payment-db has 5 halls from schema.sql', payTables.length === 5, payTables);
const payments = g.nodes.find((n) => n.kind === 'table' && n.name === 'payments');
const cols = g.edges.filter((e) => e.kind === 'HAS_COLUMN' && e.from === payments?.id).map((e) => node(e.to)!);
check('payments table has 8 columns with pk/fk', cols.length === 8 && cols.some((c) => c.meta.pk) && cols.some((c) => c.meta.fk === 'merchants'), cols.map((c) => c.name));
check('kyc verifications table inferred from SQLAlchemy __tablename__', g.nodes.some((n) => n.kind === 'table' && n.name === 'verifications'));
check('OpenAPI schemas become objects (Payment, RefundRequest)', ['Payment', 'RefundRequest'].every((o) => g.nodes.some((n) => n.kind === 'object' && n.name === o && edges('svc:payment-service', n.id, 'HAS_OBJECT').length)));

console.log('\nBlueprints & control room');
const payDocs = edges('svc:payment-service', undefined, 'DOCUMENTED_BY').map((e) => node(e.to)!);
check('payment-service has README + OpenAPI + architecture doc + config URLs', payDocs.length >= 4 && payDocs.some((d) => d.meta.type === 'readme') && payDocs.some((d) => d.meta.type === 'api') && payDocs.some((d) => d.meta.url), payDocs.map((d) => d.displayName));
check('root docs/payment-architecture.md associated to payment-service', payDocs.some((d) => d.path === 'docs/payment-architecture.md'));
check('docs/settlement-runbook.md associated to settlement-engine as runbook', edges('svc:settlement-engine', undefined, 'DOCUMENTED_BY').some((e) => node(e.to)!.meta.type === 'runbook'));
const cfg = node('cfg:payment-service');
const entries = (cfg?.meta.entries as any[]) ?? [];
check('control room has entries from .env.example', entries.some((e) => e.key === 'RETRY_COUNT' && e.value === '3'), entries.map((e) => e.key));
check('secrets are masked', entries.every((e) => !e.secret || !e.value || e.value === '••••••••'), entries.filter((e) => e.secret));

console.log('\nStructure (Floors / Rooms / Machines)');
const floors = g.edges.filter((e) => e.kind === 'CONTAINS' && e.from === 'svc:payment-service').map((e) => node(e.to)!.name).sort();
check('payment-service floors = src modules', ['api', 'clients', 'domain', 'events', 'persistence'].every((m) => floors.includes(m)), floors);
const svcRoom = g.nodes.find((n) => n.kind === 'class' && n.name === 'PaymentService');
const machines = g.edges.filter((e) => e.kind === 'CONTAINS' && e.from === svcRoom?.id).map((e) => node(e.to)!.name);
check('PaymentService room has createPayment machine with source line', machines.includes('createPayment') && !!g.nodes.find((n) => n.kind === 'function' && n.name === 'createPayment')?.source?.line, machines);
check('CALLS edge createPayment → validatePayment', g.edges.some((e) => e.kind === 'CALLS' && node(e.from)?.name === 'createPayment' && node(e.to)?.name === 'validatePayment'));
check('door links to its handler machine', g.nodes.filter((n) => n.kind === 'endpoint').some((n) => !!n.meta.handlerId));

console.log('\nWorld mapping');
check('every building has a district', w.buildings.every((b) => b.districtId));
check('roads reference existing buildings', w.roads.every((r) => w.buildings.some((b) => b.id === r.from) && w.buildings.some((b) => b.id === r.to)));
check('DB pipes are underground', w.roads.filter((r) => r.protocol === 'DB').every((r) => r.underground && r.type === 'pipe'));
check('kafka roads are railways', w.roads.filter((r) => r.protocol === 'KAFKA').every((r) => r.type === 'railway'));
check('externals live in Outside World', w.districts.find((d) => d.outside)?.buildingIds.length === 5);
check('isolated stat', w.stats.isolated === 1);
check('payment building has 6 doors, 6 floors, blueprints and control room', (() => { const b = w.buildings.find((b) => b.rawName === 'payment-service')!; return b.doors.length === 6 && b.floors.length === 6 && b.blueprints.length >= 4 && !!b.controlRoom; })());
check('no overlapping buildings inside a district', (() => {
  for (const d of w.districts) {
    const bs = d.buildingIds.map((id) => w.buildings.find((b) => b.id === id)!);
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i], b = bs[j];
      if (Math.abs(a.position.x - b.position.x) < (a.size.w + b.size.w) / 2 && Math.abs(a.position.z - b.position.z) < (a.size.d + b.size.d) / 2) return false;
    }
  }
  return true;
})());

console.log('\nV0.2 Voyages (Follow the Flow)');
const voyages = w.voyages;
check('voyages are generated', voyages.length >= 10, voyages.length);
const cp = voyages.find((v) => v.name === 'Create Payment');
check('Create Payment voyage exists (from POST /payments)', !!cp && cp.origin.label === 'POST /payments', cp?.origin);
check('Create Payment has 15+ stops across 5+ buildings', !!cp && cp.steps.length >= 15 && cp.stats.services >= 5, cp?.stats);
const stopTitles = cp?.steps.map((s) => s.title) ?? [];
check('…visits Risk Engine, Kafka, Ledger Service, Ledger DB, Payment DB', ['Risk Engine', 'Kafka', 'Ledger Service', 'Ledger DB', 'Payment DB'].every((t) => stopTitles.includes(t)), stopTitles);
check('…crosses an external bridge (Sanctions List)', cp?.steps.some((s) => s.kind === 'external'));
check('…has DB write steps with table columns', !!cp && cp.steps.some((s) => s.kind === 'db' && s.writes.some((x) => x.table === 'payments' && x.columns.includes('customer_id'))));
const idField = cp?.fields.find((f) => f.name === 'id');
check('field id is created in PaymentService.createPayment()', !!idField && idField.events.some((e) => e.kind === 'created' && cp!.steps[e.step].operation === 'PaymentService.createPayment()'), idField?.events);
check('field id is stored in payments.id and ledger_entries.id', !!idField && ['payments.id', 'ledger_entries.id'].every((d) => idField.events.some((e) => e.kind === 'stored' && e.detail === d)));
check('status literal value captured (AUTHORIZED)', cp?.fields.find((f) => f.name === 'status')?.exampleValue === 'AUTHORIZED', cp?.fields.find((f) => f.name === 'status'));
check('input fields come from OpenAPI schema (amount, currency)', ['amount', 'currency'].every((n) => cp?.fields.some((f) => f.name === n && f.origin === 'input')));
check('every step has evidence and a confidence in (0,1]', !!cp && cp.steps.every((s) => s.evidence.length > 0 && s.confidence > 0 && s.confidence <= 1));
check('voyage confidence label is confirmed/likely', !!cp && ['confirmed', 'likely'].includes(cp.confidenceLabel), cp?.confidence);
check('a message-consumer voyage exists (On payment.created → Ledger Service)', voyages.some((v) => v.origin.kind === 'topic' && /payment\.created/.test(v.name)));
check('suggested voyages are marked (>= 4)', voyages.filter((v) => v.suggested).length >= 4);
check('example data note is present', !!cp?.dataNote && /never production/i.test(cp.dataNote));
check('steps reference world buildings/machines', !!cp && cp.steps.every((s) => w.buildings.some((b) => b.id === s.buildingId)) && cp.steps.filter((s) => s.machineId).length >= 8);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
