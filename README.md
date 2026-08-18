# ⛵ Code.Voyage v0.1 — *Your software is a world. Go explore it.*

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
pnpm demo             # analyzes examples/sample-world and serves the world on http://localhost:4173
```

Then open **http://localhost:4173** — you'll see the voyage begin (loading sequence), the reveal, and the banner *YOUR WORLD IS READY — GO EXPLORE IT*.

To explore your own repository:

```bash
pnpm serve /path/to/your/repo         # runs the built CLI (node packages/engine/dist/cli.js); add --open to launch the browser
```

or click **⛵ START VOYAGE** in the UI and paste a local path. The world is also written to `<repo>/.voyage/{graph,world}.json`.

Development (hot reload for the viewer, proxying `/api` to the engine on :4173):

```bash
pnpm dev:engine examples/sample-world # terminal 1 — engine + API (tsx, hot reload)
pnpm dev                              # terminal 2 — Vite dev server on http://localhost:5173
```

## What v0.1 does (Must-Haves)

| # | Capability | Where |
|---|---|---|
| 1 | Start Voyage — connect a repository (local path, GitHub clone dir…) | Start Voyage dialog / `voyage serve <repo>` |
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

## Repository layout

```
packages/engine   @code-voyage/engine  — analyzers, knowledge graph, world mapper, local server, CLI (bin: voyage)
packages/viewer   @code-voyage/viewer  — Vite + Three.js world (World Map / Explore), navigator, travel guide, search
examples/sample-world                — synthetic fintech monorepo used for the demo and the tests
docs/WORLD_GRAMMAR.md                — the Software-to-World mapping rules
```

## CLI

```
voyage analyze <repo> [-o <dir>] [--ai] [--name <name>]   analyze → graph.json + world.json + text summary
voyage serve [repo] [--port 4173] [--ai] [--open]         local server + viewer (analyze the repo if given)
voyage summary <repo>                                    text summary only (districts, buildings, routes)
```

`pnpm test` runs 54 regression checks against the demo repository.

## `voyage.yml` (optional, at the repo root; `codecraft.yml` is still accepted)

Static analysis cannot know everything. This file adds what humans know:

```yaml
name: Sample
domains:                       # domain -> service globs (overrides keyword classification)
  Payment: [payment-*, ledger-service]
services:
  payment-service:
    displayName: Payment Service
    kind: backend              # backend | engine | worker | frontend | gateway | library
    docs:                      # blueprints hosted elsewhere
      - { title: Payment Architecture, url: https://notion.so/…, type: architecture }
docs:                          # system-level blueprints
  - { title: Platform overview, url: https://…, type: architecture }
externals:                     # host -> friendly name
  api.veriff.com: Veriff
ignore: [legacy-vendor]
```

## AI (optional)

`--ai` (or the checkbox in the Start Voyage dialog) sends a compact summary of the discovered services (names, paths, endpoints, modules, dependencies — never source code) to Claude (`claude-opus-5` via the Anthropic SDK) to refine domain names, display names and one-line descriptions. Requires `ANTHROPIC_API_KEY` (or an `ant auth login` profile) on the machine running the engine. Everything else is deterministic.

## How detection works (short)

* **Discovery** — `docker-compose.yml` services (`build:` → code, `image:` → databases/brokers/caches/gateways), monorepo folders (`services/`, `apps/`, `packages/`, …), or a single root service (monoliths are split by top-level module).
* **Code facts** — TypeScript compiler API for TS/JS (imports, classes, methods, functions, Express/Fastify/Nest routes, router mounts, proxies, `fetch`/`axios`/`got` calls incl. `axios.create({baseURL})`, `process.env`, kafkajs/amqplib/NATS/SQS, pg/knex/prisma/typeorm/mongoose/sequelize, SQL strings, WebSocket/gRPC usage). Pattern analyzer for Python (FastAPI/Flask/Django, SQLAlchemy, requests/httpx, kafka/pika), Go (gin/echo/chi/net-http, pgx/gorm), Java/Kotlin (Spring), Ruby, PHP, C#, Rust.
* **Specs** — OpenAPI/Swagger (endpoints, input/output schemas, objects), `*.sql` schemas, `schema.prisma`, `.env*`, config json/yaml, README/docs.
* **Resolution** — URLs → hosts → services (compose names, package names, env var names such as `RISK_SERVICE_URL`, compose env values, ports, path-based routing for gateways); topics → brokers; tables → databases (compose env, depends_on, name affinity, or an inferred `<service>-db`); SDK packages → external services. Every edge carries `evidence` (`ast | env | compose-env | compose | path | import | sdk | openapi`) and a confidence shown in the Connection Inspector.

## Contact

hi@code.voyage
