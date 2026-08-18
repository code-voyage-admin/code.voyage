<p align="center"><img src="assets/brand/logo-lockup.svg" alt="Code.Voyage" width="420"></p>

# Code.Voyage v0.2 — *Your software is a world. Go explore it. Follow the journey.*

Code.Voyage turns a real software repository into an explorable, Minecraft-like 3D world:
**Districts** (business domains) → **Buildings** (services) → **Floors** (modules) → **Rooms** (classes / files) → **Machines** (functions) → **Source code**.
Routes between buildings are real, detected dependencies (REST, gRPC, Kafka, RabbitMQ, WebSocket, DB, imports, external APIs).

**Vocabulary** — the whole product speaks travel: **World Map** (top-down architecture view) · **Start Voyage** (connect a repository) · **Explore** (walk the streets in first person) · **Visit Building** (go inside a service) · **Follow Route** (inspect a connection) · **Blueprint** (documentation) · **Lonely Island** (a building with no routes) · **Live Voyage** (the future runtime layer).

Every visual element has semantic meaning — see [docs/WORLD_GRAMMAR.md](docs/WORLD_GRAMMAR.md).

```
Git repository ─▶ Code Analyzer ─▶ Software Knowledge Graph ─▶ World Mapping Engine ─▶ 3D World (World Map / Explore)
```

## Quick start

```bash
pnpm install
pnpm build            # builds the engine (tsc) and the viewer (vite)
pnpm demo             # explores Code.Voyage itself (this repository) on http://localhost:4173
pnpm sample:petclinic # clone the Spring PetClinic Microservices sample (Apache-2.0) into examples/
pnpm demo:petclinic   # explore Spring PetClinic Microservices (Java / Spring Cloud) — the reference sample
pnpm demo:nebula      # explore Nebula Books, a small synthetic multi-language sample used by the tests
```

Then open **http://localhost:4173** — you'll see the voyage begin (loading sequence), the reveal, and the banner *YOUR WORLD IS READY — GO EXPLORE IT*.

To explore your own repository:

```bash
pnpm serve /path/to/your/repo         # runs the built CLI (node packages/engine/dist/cli.js); add --open to launch the browser
```

or click **⛵ START VOYAGE** in the UI and paste a local path. The world is also written to `<repo>/.voyage/{graph,world}.json`.

Development (hot reload for the viewer, proxying `/api` to the engine on :4173):

```bash
pnpm dev:engine .                    # terminal 1 — engine + API (tsx, hot reload)
pnpm dev                              # terminal 2 — Vite dev server on http://localhost:5173
```

## What v0.1 does (Must-Haves)

| # | Capability | Where |
|---|---|---|
| 1 | Start Voyage — connect a repository (local path, GitHub clone dir…) | Start Voyage dialog / `code.voyage serve <repo>` |
| 2 | Analyze software structure (TS/JS via AST; Python/Go/Java/Kotlin/Ruby/PHP/C#/Rust via patterns) | `packages/engine/src/analyzers/*` |
| 3 | Software Knowledge Graph (nodes: system, domain, service, module, class, function, endpoint, database, table, column, broker, topic, external, document, config, object; edges: CONTAINS, HAS_ENDPOINT, DEPENDS_ON, PRODUCES, CONSUMES, READS_WRITES, DOCUMENTED_BY, HAS_CONFIG, IMPORTS, CALLS…) | `graph/types.ts`, `.voyage/graph.json` |
| 4 | Generate 3D world (districts, buildings sized by code volume, doors, routes, interiors) | `world/mapper.ts` → `.voyage/world.json` |
| 5 | District / Building hierarchy with LOD (labels & doors appear as you approach; floors peel inside) | viewer |
| 6 | Automatic dependency detection (HTTP client calls + env/compose resolution, proxies, Kafka/RabbitMQ/NATS/SQS topics, ORM/SQL tables, workspace imports, SDKs → external services) | `analyzers/connections.ts` |
| 7 | Visual routes with per-protocol language (road / express lane / energy line / railway / logistics route / underground pipe / corridor / bridge) | `scene/meshes.ts` |
| 8 | Lonely Island detection (no routes in or out → 🏝 LONELY ISLAND, dead trees, warning post) | analyzer status + viewer |
| 9 | Travel Guide — Building Inspector (type, domain, status, endpoints, objects, dependencies, dependents, tables, floors, blueprints, control room) | `ui/inspector.ts` |
| 10 | Follow Route — Connection Inspector (from/to, protocol, method, endpoint, input/output schema, source file:line, evidence & confidence) | `ui/inspector.ts` |
| 11 | Database as Storage Facility (tank building; halls = tables; plates = columns with PK/FK; who reads/writes) | interior builder |
| 12 | Blueprints (README, docs/, OpenAPI, schema, runbooks, plus URLs from `voyage.yml`) → opens the document | Blueprint Cabinet |
| 13 | World Map (orbit / zoom / pan / fly to / highlight connected buildings) | viewer |
| 14 | Explore (first person, WASD + mouse, `E` to visit the building you look at) | viewer |
| 15 | Search & navigate (services, endpoints, tables, columns, topics, classes, functions, files, config keys, docs) — `/` or ⌘K | `ui/search.ts` |
| 16 | Source code link (VIEW CODE opens the exact lines; door → handler machine; machine → callers/callees) | `/api/source` |

Also: **Control Room** (env / config with secrets masked), **Cargo Bay** (data objects from OpenAPI schemas, DTOs, ORM models), **Topics** on brokers (producers → consumers), monolith support (a single-service repo is split into buildings by top-level module), optional **AI refinement** (`--ai`, Claude classifies domains / names / one-line descriptions on top of the deterministic graph).

Explicitly **not** in v0.1 (that is the future **Live Voyage** layer): runtime traffic, OpenTelemetry, metrics, logs, replay, root-cause analysis, deployments.

## V0.2 — Follow the Flow

V0.1 answered *what does my software look like?* V0.2 answers **how does something move through my software?**

* **Voyage Engine** (`packages/engine/src/voyage/voyage-builder.ts`) — from every entry point (door / message consumer) it follows the call graph, cross-service routes, shipments (Kafka/RabbitMQ) and storage to build a **Voyage**: ordered **stops** (function, door, shipment, storage, external), each with transport, input/output objects, fields created / changed / carried / read, DB writes/reads, source location, **evidence** and **confidence** (● confirmed · ◐ likely · ○ inferred · ? unknown). Deterministic; AI never invents architecture.
* **Cargo & Field Evolution** — the TS analyzer records per-function data-flow facts (param/return types, object-literal keys, `x.y = …` assignments with literal values, property reads). The voyage turns them into a **Journey Passport**: for every field — origin, where it was created / changed / stored (`payments.customer_id`), and where it travelled. Values are **example data** (synthetic / schema-based) and labelled as such; secrets are masked.
* **Voyage Player** — ▶ Start Voyage: the world dims, a glowing **Cargo** travels the routes with the camera following (drag to take control), pausing at every stop with a **Step card** (input/output, generated/changed, storage, calls, source, *Why is this here?* evidence). Play / pause / prev / next / restart / speed 0.5–4x / jump to stop; ends with **✓ VOYAGE COMPLETE** (stops, routes, objects changed, fields created, database writes).
* **Suggested Voyages** — meaningful business flows are named from endpoints / OpenAPI (`POST /payments` → *Create Payment*, `POST /payments/{id}/capture` → *Capture Payment*, consumers → *On payment.created → Ledger Service*) and listed in the World Map, the Travel Guide and on doors.
* **Navigation** — **Teleport** (`/` or ⌘K) now includes voyages and fields; **Mini-map** (top right: districts, buildings, YOU, live voyage route — click to fly); **World Layers** (`L`: services / APIs / databases / queues / externals / routes / labels + Architecture / Data / API / Documentation views).
* **Ask the World** (`A`) — spatial Q&A: *Where is paymentId created?* · *What uses Risk Engine?* · *What happens after POST /payments?* · *Where is Payment stored?* · *What connects Payment Service and Ledger Service?* · *Why is Old Refund Service isolated?* · *Where is the architecture document for Payment Service?* Answers teleport, highlight and show evidence. Deterministic rules first; optional Claude fallback via `/api/ask` (only a secret-free world summary is sent — never code, config values or example data).

* **P2 extras** — trains and trucks shuttle on Kafka railways / RabbitMQ routes and the cargo rides a shipment vehicle; branching flows fan out as ghost cargos (several consumers of one topic, several calls from one function); **custom avatar & name** (⛵ button), **day/night cycle & weather** (☀️/🌙/🌧/🌨/🌫 — atmosphere only, no software meaning), **multiplayer-lite presence** (everyone connected to the same engine sees each other's avatar in the world and on the mini-map — `/api/presence`), **building customization** in `voyage.yml` (`services.<name>.style: { color, emoji, height, sign }`), and **achievements / XP** (🏅 — Landfall, Bon voyage, Follow the flow, Island hopper, Cartographer…).

Not in V0.2 (reserved for **Live Voyage**): OpenTelemetry, real traffic, production data, metrics, incidents.

## Repository layout

```
packages/engine   code.voyage  — analyzers, knowledge graph, world mapper, local server, CLI (bin: code.voyage)
packages/viewer   @code-voyage/viewer  — Vite + Three.js world (World Map / Explore), navigator, travel guide, search
packages/vscode   code-voyage (VS Code) — extension: engine + viewer embedded in a webview, "Open in editor" bridge
packages/desktop  @code-voyage/desktop — Electron mac app: engine in-process, File ▸ Open Repository…, DMG via electron-builder
examples/nebula-books                — synthetic multi-language sample (TS/Go/Python) used by the regression tests
examples/spring-petclinic-microservices — reference sample: Spring PetClinic Microservices (cloned, git-ignored)
benchmarks/                          — Code.Voyage Benchmark suites (ground truth + scorer); first suite: PetClinic (B01–B03)
docs/WORLD_GRAMMAR.md                — the Software-to-World mapping rules
```

## Distribution — CLI · VS Code extension · mac App

All three ship the same engine + viewer; `pnpm build` (viewer → engine, viewer copied into `packages/engine/dist/viewer`) is the shared step.

| Target | Build | Output | Install / run |
| --- | --- | --- | --- |
| **CLI** (npm) | `pnpm package:cli` | `release/code.voyage-<v>.tgz` | `npm i -g ./release/code.voyage-<v>.tgz` → `code.voyage serve <repo> --open` (or `npm publish` from `packages/engine`; then `npx code.voyage serve .`) |
| **VS Code** | `pnpm package:vscode` | `release/code-voyage-<v>.vsix` | `code --install-extension release/code-voyage-<v>.vsix` → status bar **🌐 Voyage** / command *Code.Voyage: Open World* |
| **mac App** | `pnpm package:mac` | `release/desktop/Code.Voyage-<v>-{arm64,x64}.dmg` (+ `.zip`) | open the DMG, drag to Applications; *File ▸ Open Repository…* (⌘O), or `open -a Code.Voyage <repo>` |

- The npm package is self-contained (engine + built viewer, ~1 MB); `code.voyage serve` needs Node ≥ 20 only.
- The extension bundles the engine as a single ESM file and runs it with VS Code's own Node runtime (`ELECTRON_RUN_AS_NODE`), so users need no Node install; the world is shown in a webview (`codeVoyage.openIn: panel|browser`). See [packages/vscode/README.md](packages/vscode/README.md).
- The mac app runs the engine in the Electron main process, remembers recent repositories, and opens files from the world's source view in VS Code/Cursor (`code -g file:line`) when available. The DMG is unsigned (`identity: null`) — set `CSC_LINK`/`CSC_KEY_PASSWORD` and drop `identity: null` in `packages/desktop/package.json` to sign & notarize.
- Dev loops: `pnpm --filter ./packages/vscode watch` + F5-style *Extension Development Host* pointing at `packages/vscode`; `pnpm --filter ./packages/desktop start [repo]`.

## CLI

```
code.voyage analyze <repo> [-o <dir>] [--ai] [--name <name>]   analyze → graph.json + world.json + text summary
code.voyage serve [repo] [--port 4173] [--ai] [--open]         local server + viewer (analyze the repo if given)
                         [--viewer <dir>]                      (use another built viewer; default: bundled)
code.voyage summary <repo>                                    text summary only (districts, buildings, routes)
code.voyage bench <suite-dir> [--case B01] [--json] [-v]      score detected voyages against a ground-truth suite
code.voyage --version
```

`pnpm test` runs the **Code.Voyage Benchmark** (`benchmarks/petclinic`: hand-written ground-truth voyages B01 Find Owner · B02 Add Visit · B03 Full Page Aggregate, scored on node/route recall, false routes and evidence coverage — `code.voyage bench <suite>`; currently 100%) after 81 regression checks (structure, routes, storage, blueprints, voyages) against Nebula Books, plus Java/Spring checks when the PetClinic sample is cloned.

`pnpm bench` runs the **Code.Voyage Benchmark — PetClinic** (`benchmarks/petclinic`): world checks + three Voyages
(B01 Find Owner ⭐, B02 Add Visit ⭐⭐, B03 Full Page Aggregate ⭐⭐⭐) scored for node recall, route precision/recall,
false edges and evidence coverage — see [benchmarks/README.md](benchmarks/README.md).

## `voyage.yml` (optional, at the repo root; `codecraft.yml` is still accepted)

Static analysis cannot know everything. This file adds what humans know:

```yaml
name: Nebula Books
domains:                       # domain -> service globs (overrides keyword classification)
  Orders: [order-service, old-coupon-service]
services:
  order-service:
    displayName: Order Service
    kind: backend              # backend | engine | worker | frontend | gateway | library
    style: { color: '#4f8cff', emoji: '📚', height: 18, sign: 'ORDERS' }   # optional look
    docs:                      # blueprints hosted elsewhere
      - { title: Order Flow Design, url: https://…, type: architecture }
docs:                          # system-level blueprints
  - { title: Platform overview, url: https://…, type: architecture }
externals:                     # host -> friendly name
  api.starcarrier.example: StarCarrier
ignore: [legacy-vendor]
```

## AI (optional)

`--ai` (or the checkbox in the Start Voyage dialog) sends a compact summary of the discovered services (names, paths, endpoints, modules, dependencies — never source code) to Claude (`claude-opus-5` via the Anthropic SDK) to refine domain names, display names and one-line descriptions. Requires `ANTHROPIC_API_KEY` (or an `ant auth login` profile) on the machine running the engine. Everything else is deterministic.

## How detection works (short)

* **Discovery** — `docker-compose.yml` services (`build:` → code; `image:` → databases/brokers/caches, or matched to a source directory of the same name, e.g. `springcommunity/…-customers-service` ↔ `spring-petclinic-customers-service/`; observability images like Prometheus/Grafana/Zipkin are skipped until Live Voyage), Maven `<modules>` / Gradle `include`, monorepo folders (`services/`, `apps/`, `packages/`, …), or a single root service (monoliths are split by top-level module). JVM modules follow the package below the common root (`web/`, `model/`, …).
* **Code facts** — TypeScript compiler API for TS/JS (imports, classes, methods, functions, Express/Fastify/Nest routes, router mounts, proxies, `fetch`/`axios`/`got` calls incl. `axios.create({baseURL})`, `process.env`, kafkajs/amqplib/NATS/SQS, pg/knex/prisma/typeorm/mongoose/sequelize, SQL strings, WebSocket/gRPC usage). Pattern analyzer for Python (FastAPI/Flask/Django, SQLAlchemy, requests/httpx, kafka/pika), Go (gin/echo/chi/net-http, pgx/gorm, kafka-go), Java/Kotlin (Spring `@RestController`/`@RequestMapping`/`@GetMapping…`, Feign clients, WebClient/RestTemplate `.uri("http://other-service/…")`, JPA repositories/`@Table`, `@Value("${…}")`), Ruby, PHP, C#, Rust. Service URLs in `application.yml`/`.properties` (`lb://x`, `http://x:port`, Spring Cloud Gateway routes) become routes with *config* evidence.
* **Specs** — OpenAPI/Swagger (endpoints, input/output schemas, objects), `*.sql` schemas, `schema.prisma`, `.env*`, config json/yaml, README/docs.
* **Resolution** — URLs → hosts → services (compose names, package names, env var names such as `RISK_SERVICE_URL`, compose env values, ports, path-based routing for gateways); topics → brokers; tables → databases (compose env, depends_on, name affinity, or an inferred `<service>-db`); SDK packages → external services. Every edge carries `evidence` (`ast | env | compose-env | compose | path | import | sdk | openapi`) and a confidence shown in the Connection Inspector.

## Contact

hi@code.voyage
