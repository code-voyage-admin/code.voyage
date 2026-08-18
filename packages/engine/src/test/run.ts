/**
 * Regression tests against examples/nebula-books (synthetic sample) and, when cloned
 * (`pnpm sample:petclinic`), examples/spring-petclinic-microservices. Run: pnpm test
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeRepository } from '../analyzers/analyze.js';
import { mapWorld } from '../world/mapper.js';
import type { KnowledgeGraph } from '../graph/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const demo = path.resolve(here, '../../../../examples/nebula-books');
const petclinic = path.resolve(here, '../../../../examples/spring-petclinic-microservices');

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

console.log('\nNebula Books — Discovery');
check('finds all 11 code services (10 services + shared lib)', g.nodes.filter((n) => n.kind === 'service').length === 11, g.nodes.filter((n) => n.kind === 'service').map((n) => n.name));
check('finds databases from compose', ['db:catalog-db', 'db:order-db', 'db:inventory-db', 'db:shipping-db', 'db:review-db', 'db:redis', 'db:elasticsearch'].every((id) => node(id)));
check('finds brokers (kafka, rabbitmq)', node('broker:kafka') && node('broker:rabbitmq'));
check('config name is used as system name', g.system.name === 'Nebula Books');

console.log('\nClassification (World Grammar)');
check('api-gateway is a gateway', byName('api-gateway')?.serviceKind === 'gateway');
check('search-indexer is an engine', byName('search-indexer')?.serviceKind === 'engine');
check('storefront is a frontend', byName('storefront')?.serviceKind === 'frontend');
check('shared is a library', byName('shared')?.serviceKind === 'library');
check('notification-worker is a worker/engine (queue consumer, no endpoints)', ['worker', 'engine'].includes(byName('notification-worker')?.serviceKind ?? ''));
check('order-service is in Orders domain (config override)', byName('order-service')?.domain === 'Orders');
check('shipping-service is in Fulfilment domain', byName('shipping-service')?.domain === 'Fulfilment');
check('old-coupon-service is a lonely island', byName('old-coupon-service')?.status === 'isolated');
check('order-db lands in Orders district (owner domain)', node('db:order-db')?.domain === 'Orders');
check('custom style from voyage.yml reaches the building', w.buildings.find((b) => b.rawName === 'order-service')?.style?.emoji === '📚');

console.log('\nEndpoints (Doors)');
const orderEps = edges('svc:order-service', undefined, 'HAS_ENDPOINT').map((e) => node(e.to)!.name);
check('order-service has POST /orders (mounted router)', orderEps.includes('POST /orders'), orderEps);
check('order-service has POST /orders/{id}/pay merged with OpenAPI', orderEps.some((p) => /pay/.test(p)));
check('router mounts merge with OpenAPI (no duplicate unmounted routes)', !orderEps.includes('POST /'), orderEps);
const pay = g.nodes.find((n) => n.kind === 'endpoint' && /POST \/orders\/(\{id\}|:id)\/pay/.test(n.name));
check('OpenAPI enriches endpoint output schema', pay?.meta.output === 'Order', pay?.meta);
check('shipping-service (python fastapi) has POST /shipping/shipments', edges('svc:shipping-service', undefined, 'HAS_ENDPOINT').some((e) => node(e.to)!.name === 'POST /shipping/shipments'));
check('inventory-service (go gin) has POST /stock/reserve', edges('svc:inventory-service', undefined, 'HAS_ENDPOINT').some((e) => node(e.to)!.name === 'POST /stock/reserve'));

console.log('\nRoutes');
const orderInv = edges('svc:order-service', 'svc:inventory-service')[0];
check('order → inventory REST route via axios baseURL env', orderInv?.protocol === 'REST' && orderInv.meta.endpoint === '/stock/reserve', orderInv?.meta);
check('order → inventory resolves the endpoint node', !!orderInv?.meta.endpointId);
check('order → kafka railway with topic order.placed', edges('svc:order-service', 'broker:kafka').some((e) => e.protocol === 'KAFKA' && e.meta.topic === 'order.placed'));
check('search-indexer consumes order.paid (CONSUMES edge)', g.edges.some((e) => e.kind === 'CONSUMES' && e.to === 'svc:search-indexer' && e.meta.topic === 'order.paid'));
check('order → rabbitmq logistics route (sendToQueue notifications)', edges('svc:order-service', 'broker:rabbitmq').some((e) => e.protocol === 'RABBITMQ'));
check('notification-worker consumes rabbitmq queue', g.edges.some((e) => e.kind === 'CONSUMES' && e.to === 'svc:notification-worker'));
check('order → order-db pipe with tables', edges('svc:order-service', 'db:order-db').some((e) => e.protocol === 'DB' && (e.meta.tables as string[]).includes('orders')));
check('gateway → catalog via proxy middleware', edges('svc:api-gateway', 'svc:catalog-service').some((e) => e.meta.method === 'PROXY'));
check('storefront → api-gateway (compose env resolves VITE_API_URL)', edges('svc:storefront', 'svc:api-gateway').length > 0);
check('order → Stripe external (SDK)', edges('svc:order-service').some((e) => e.protocol === 'EXTERNAL' && node(e.to)?.displayName === 'Stripe'));
check('shipping → StarCarrier external (httpx literal URL, named via config)', edges('svc:shipping-service').some((e) => e.protocol === 'EXTERNAL' && node(e.to)?.displayName === 'StarCarrier'));
check('order → shared internal import (workspace package)', edges('svc:order-service', 'svc:shared').some((e) => e.protocol === 'INTERNAL'));
check('catalog → redis pipe', edges('svc:catalog-service', 'db:redis').length > 0);
check('old-coupon-service has no routes', edges('svc:old-coupon-service').length === 0 && g.edges.filter((e) => e.kind === 'DEPENDS_ON' && e.to === 'svc:old-coupon-service').length === 0);

console.log('\nStorage & objects');
const orderTables = g.edges.filter((e) => e.kind === 'HAS_TABLE' && e.from === 'db:order-db').map((e) => node(e.to)!.name).sort();
check('order-db has 4 halls from schema.sql', orderTables.length === 4, orderTables);
const orders = g.nodes.find((n) => n.kind === 'table' && n.name === 'orders');
const cols = g.edges.filter((e) => e.kind === 'HAS_COLUMN' && e.from === orders?.id).map((e) => node(e.to)!);
check('orders table has 8 columns with pk/fk', cols.length === 8 && cols.some((c) => c.meta.pk) && cols.some((c) => c.meta.fk === 'customers'), cols.map((c) => c.name));
check('shipments table inferred from SQLAlchemy __tablename__', g.nodes.some((n) => n.kind === 'table' && n.name === 'shipments'));
check('OpenAPI schemas become objects (Order, ReturnRequest)', ['Order', 'ReturnRequest'].every((o) => g.nodes.some((n) => n.kind === 'object' && n.name === o && edges('svc:order-service', n.id, 'HAS_OBJECT').length)));

console.log('\nBlueprints & control room');
const orderDocs = edges('svc:order-service', undefined, 'DOCUMENTED_BY').map((e) => node(e.to)!);
check('order-service has README + OpenAPI + architecture doc + config URLs', orderDocs.length >= 4 && orderDocs.some((d) => d.meta.type === 'readme') && orderDocs.some((d) => d.meta.type === 'api') && orderDocs.some((d) => d.meta.url), orderDocs.map((d) => d.displayName));
check('root docs/order-architecture.md associated to order-service', orderDocs.some((d) => d.path === 'docs/order-architecture.md'));
check('docs/shipping-runbook.md associated to shipping-service as runbook', edges('svc:shipping-service', undefined, 'DOCUMENTED_BY').some((e) => node(e.to)!.meta.type === 'runbook'));
const cfg = node('cfg:order-service');
const entries = (cfg?.meta.entries as any[]) ?? [];
check('control room has entries from .env.example', entries.some((e) => e.key === 'RETRY_COUNT' && e.value === '3'), entries.map((e) => e.key));
check('secrets are masked', entries.every((e) => !e.secret || !e.value || e.value === '••••••••'), entries.filter((e) => e.secret));

console.log('\nStructure (Floors / Rooms / Machines)');
const floors = g.edges.filter((e) => e.kind === 'CONTAINS' && e.from === 'svc:order-service').map((e) => node(e.to)!.name).sort();
check('order-service floors = src modules', ['api', 'clients', 'domain', 'events', 'persistence'].every((m) => floors.includes(m)), floors);
const svcRoom = g.nodes.find((n) => n.kind === 'class' && n.name === 'OrderService');
const machines = g.edges.filter((e) => e.kind === 'CONTAINS' && e.from === svcRoom?.id).map((e) => node(e.to)!.name);
check('OrderService room has placeOrder machine with source line', machines.includes('placeOrder') && !!g.nodes.find((n) => n.kind === 'function' && n.name === 'placeOrder')?.source?.line, machines);
check('CALLS edge placeOrder → validateOrder', g.edges.some((e) => e.kind === 'CALLS' && node(e.from)?.name === 'placeOrder' && node(e.to)?.name === 'validateOrder'));
check('door links to its handler machine', g.nodes.filter((n) => n.kind === 'endpoint').some((n) => !!n.meta.handlerId));

console.log('\nWorld mapping');
check('every building has a district', w.buildings.every((b) => b.districtId));
check('roads reference existing buildings', w.roads.every((r) => w.buildings.some((b) => b.id === r.from) && w.buildings.some((b) => b.id === r.to)));
check('DB pipes are underground', w.roads.filter((r) => r.protocol === 'DB').every((r) => r.underground && r.type === 'pipe'));
check('kafka roads are railways', w.roads.filter((r) => r.protocol === 'KAFKA').every((r) => r.type === 'railway'));
check('externals live in Outside World', w.districts.find((d) => d.outside)?.buildingIds.length === 5);
check('isolated stat', w.stats.isolated === 1);
check('order building has 6 doors, 6 floors, blueprints and control room', (() => { const b = w.buildings.find((b) => b.rawName === 'order-service')!; return b.doors.length === 6 && b.floors.length === 6 && b.blueprints.length >= 4 && !!b.controlRoom; })());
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
const po = voyages.find((v) => v.name === 'Place Order' || v.origin.label === 'POST /orders');
check('Place Order voyage exists (from POST /orders)', !!po && po.origin.label === 'POST /orders', po?.origin);
check('Place Order has 12+ stops across 5+ buildings', !!po && po.steps.length >= 12 && po.stats.services >= 5, po?.stats);
const stopTitles = po?.steps.map((s) => s.title) ?? [];
check('…visits Inventory Service, Kafka, Search Indexer, Order DB', ['Inventory Service', 'Kafka', 'Search Indexer', 'Order DB'].every((t) => stopTitles.includes(t)), stopTitles);
check('…has DB write steps with table columns', !!po && po.steps.some((s) => s.kind === 'db' && s.writes.some((x) => x.table === 'orders' && x.columns.includes('customer_id'))));
const idField = po?.fields.find((f) => f.name === 'id');
check('field id is created in OrderService.placeOrder()', !!idField && idField.events.some((e) => e.kind === 'created' && po!.steps[e.step].operation === 'OrderService.placeOrder()'), idField?.events);
check('field id is stored in orders.id', !!idField && idField.events.some((e) => e.kind === 'stored' && e.detail === 'orders.id'));
check('status literal value captured (PLACED)', po?.fields.find((f) => f.name === 'status')?.exampleValue === 'PLACED', po?.fields.find((f) => f.name === 'status'));
check('input fields come from OpenAPI schema (amount, currency)', ['amount', 'currency'].every((n) => po?.fields.some((f) => f.name === n && f.origin === 'input')));
check('every step has evidence and a confidence in (0,1]', !!po && po.steps.every((s) => s.evidence.length > 0 && s.confidence > 0 && s.confidence <= 1));
check('voyage confidence label is confirmed/likely', !!po && ['confirmed', 'likely'].includes(po.confidenceLabel), po?.confidence);
check('a message-consumer voyage exists (On order.placed / order.paid)', voyages.some((v) => v.origin.kind === 'topic' && /order\.(placed|paid)/.test(v.name)));
check('suggested voyages are marked (>= 4)', voyages.filter((v) => v.suggested).length >= 4);
check('example data note is present', !!po?.dataNote && /never production/i.test(po.dataNote));
check('steps reference world buildings/machines', !!po && po.steps.every((s) => w.buildings.some((b) => b.id === s.buildingId)) && po.steps.filter((s) => s.machineId).length >= 6);

if (fs.existsSync(path.join(petclinic, 'pom.xml'))) {
  console.log('\nSpring PetClinic Microservices (Java / Spring Cloud)');
  const pg = await analyzeRepository(petclinic);
  const pw = mapWorld(pg);
  const svc = (n: string) => pg.nodes.find((x) => x.kind === 'service' && x.name === n);
  const names = pg.nodes.filter((n) => n.kind === 'service').map((n) => n.name);
  check('image-only compose services are matched to Maven modules (customers/vets/visits/api-gateway…)', ['customers-service', 'vets-service', 'visits-service', 'api-gateway', 'config-server', 'discovery-server'].every((n) => names.includes(n)), names);
  check('observability containers are not buildings', !names.some((n) => /grafana|prometheus|tracing/.test(n)), names);
  check('api-gateway is a gateway', svc('api-gateway')?.serviceKind === 'gateway');
  const custEps = pg.edges.filter((e) => e.kind === 'HAS_ENDPOINT' && e.from === svc('customers-service')?.id).map((e) => pg.nodes.find((n) => n.id === e.to)!.name);
  check('Spring @RequestMapping + @GetMapping produce doors (GET /owners/{ownerId})', custEps.includes('GET /owners/{ownerId}') && custEps.includes('POST /owners'), custEps);
  check('doors point at their handler methods', pg.nodes.filter((n) => n.kind === 'endpoint' && custEps.includes(n.name)).every((n) => !!n.meta.handlerId));
  check('gateway → customers-service via WebClient .uri("http://customers-service/…")', pg.edges.some((e) => e.kind === 'DEPENDS_ON' && e.from === svc('api-gateway')?.id && e.to === svc('customers-service')?.id && e.meta.endpointId));
  check('gateway → vets/visits via lb:// routes in application.yml (config evidence)', ['vets-service', 'visits-service'].every((n) => pg.edges.some((e) => e.kind === 'DEPENDS_ON' && e.from === svc('api-gateway')?.id && e.to === svc(n)?.id && e.meta.evidence === 'config')));
  check('JPA repositories / @Table give tables (owners, pets, vets)', ['owners', 'pets', 'vets'].every((t) => pg.nodes.some((n) => n.kind === 'table' && n.name === t)));
  check('java modules follow packages (web/model), not src/main', pg.edges.filter((e) => e.kind === 'CONTAINS' && e.from === svc('customers-service')?.id).map((e) => pg.nodes.find((n) => n.id === e.to)!.name).some((m) => m === 'web' || m === 'model'));
  check('no lonely islands (every service is wired through config server / discovery)', pw.stats.isolated === 0, pw.stats);
  const getOwner = pw.voyages.find((v) => /owner/i.test(v.name) && v.stats.services >= 2);
  check('a cross-service voyage exists (gateway → customers)', !!getOwner, pw.voyages.map((v) => `${v.name}:${v.stats.services}`));
} else console.log('\n(PetClinic sample not cloned — run `pnpm sample:petclinic` to include the Java/Spring checks)');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
