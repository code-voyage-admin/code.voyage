# Code.Voyage World Grammar (v0.1)

> *Your software is a world. Go explore it.* Every visual element must have semantic meaning. A route exists because a dependency exists; a door exists because an interface exists; a building is a lonely island because the code has no connections.

## 0. Travel vocabulary

| Term | Meaning in the product |
|---|---|
| **World Map** | the top-down architecture view (orbit / zoom / pan / fly to) |
| **Start Voyage** | connect a repository and generate its world |
| **Explore** | first-person mode — walk the streets, look at doors, press `E` to visit |
| **Visit Building** | go inside a service: floors, rooms, machines, blueprint cabinet, control room, cargo bay |
| **Follow Route** | select a connection and read why it exists (protocol, endpoint, evidence, source line) |
| **Blueprint** | documentation & design intent attached to a building |
| **Lonely Island** | a building with no incoming and no outgoing route (possible dead module) |
| **Live Voyage** | the future runtime layer (traffic on routes, building health) — not in v0.1 |
| **Travel Guide** | the right-hand inspector panel |

## 1. Spatial hierarchy (LOD)

| Software | Code.Voyage | Detected from | Rendered as |
|---|---|---|---|
| System / Product | 🌍 World | repository root (`voyage.yml: name`, or folder name) | the whole map |
| Domain | 🏙 District | keyword classification of service names/paths/endpoints, `voyage.yml: domains`, optional AI | tinted ground slab with a border and a large label |
| Service | 🏢 Building | compose `build:` services, `services/*`, `apps/*`, `packages/*`, monolith top-level modules | building whose shape encodes its type (below) |
| Module | 🏬 Floor | first-level directory under the service's source root (`src/`, `app/`, `internal/`…) | stacked floor plates inside the building |
| Class / Component / File | 🧱 Room | classes (any language) or a file with top-level functions | translucent box on the floor |
| Function | ⚙️ Machine | methods, top-level functions, inline route handlers | small brass block inside the room; VIEW CODE opens the lines |
| Source code | 📄 | file + line range | code viewer modal |

Only what you approach is drawn in detail: building labels appear below a certain altitude, doors and door labels within ~60 units, machine labels within ~12 units or when their room is selected. Inside a building, floors above the active one are "peeled" (made transparent and unclickable).

## 2. Building types

| Kind | Meaning | Detected from | Shape |
|---|---|---|---|
| backend | office building — a service exposing endpoints | default | tower with lit windows, floor bands |
| engine / worker | processing engine / queue consumer | name (`engine`, `processor`, `settlement`, `risk`, `scoring`, `worker`, `batch`, `cron`…) or no endpoints + consumes | factory: sawtooth roof + chimney |
| frontend | app / web / portal | react/vue/next/… deps or `index.html`/vite config | shop with awning and sign |
| gateway | API gateway / BFF / proxy | name (`gateway`, `bff`, `proxy`, `edge`, `ingress`), proxy libs, nginx/traefik/kong images | columned hall |
| library | shared code | `packages/`, `libs/`, `common`, `shared`, no runtime capabilities | small house with pitched roof |
| database | storage facility | compose images (postgres, mysql, mongo, redis…), `schema.sql`, `schema.prisma`, ORM usage → inferred `<service>-db` | tank (cylinder + dome + rings) |
| broker | message station | compose images (kafka/redpanda, rabbitmq, nats, localstack) or kafkajs/amqplib usage → inferred | long hall with vaulted roof, platform and rails |
| external | outside world | HTTP calls to hosts with a public domain, known SDKs (stripe, twilio, sendgrid, openai, aws…) | translucent block with a wireframe globe, placed on the horizon ring |

Building size = code volume (footprint from lines of code, height from number of modules). Facade summary in the label: `endpoints · deps` (or `tables`, `topics`).

## 3. Doors = interfaces

Each API endpoint is a door on the front facade (`+z`), colored by method (GET green, POST blue, PUT/PATCH orange, DELETE red, WS purple, gRPC yellow). Up to 6 doors are drawn; more become an *Entrance Area* sign, all are listed in the inspector. A door knows its handler machine (when detectable), its OpenAPI summary / input / output / auth, and who calls it.

Detected from: Express/Fastify/Koa/Hono routes (`app.get('/x')`, `router.post`, `app.use('/prefix', router)` mounts, `fastify.route({...})`), NestJS / Spring / .NET / Rust decorators & attributes, FastAPI / Flask / Django, Go gin/echo/chi/`http.HandleFunc`, Rails/Sinatra, Laravel — merged with OpenAPI/Swagger paths.

## 4. Routes = connections

| Software connection | Route type | Protocol | Rendering |
|---|---|---|---|
| REST / HTTP call, proxy | 🛣 Road | REST / HTTP | grey slab with white dashes, direction arrow |
| gRPC | 🛤 Express Lane | GRPC | yellow slab |
| WebSocket | ⚡ Energy Line | WEBSOCKET | glowing cyan line on pylons |
| Kafka / NATS | 🚂 Railway | KAFKA | rails on sleepers |
| RabbitMQ / SQS | 🚚 Logistics Route | RABBITMQ | orange dashed route |
| Database connection | 🔵 Underground Pipe | DB | blue tube below the (semi-transparent) ground with access shafts |
| File transfer | 🚛 Cargo Route | FILE | grey slab |
| Internal import (workspace lib) | 🚶 Corridor | INTERNAL | thin pale dashes |
| External API / SDK | 🌉 Bridge | EXTERNAL | translucent arch leaving the city towards the horizon ring |

Routes are first-class objects. **Follow Route** shows *why the route exists*: each detected link with method, endpoint, topic, table list, input/output schema, `file:line` (clickable), the caller function, the evidence type (`ast`, `env`, `compose-env`, `compose`, `path`, `import`, `sdk`) and a confidence bar. Several links between the same pair with the same protocol are merged into one route (`+n more`).

## 5. Inside a building

| Facility | Meaning | Content |
|---|---|---|
| Floors | modules | rooms + machines; label with rooms/machines/loc |
| 📐 Blueprint Cabinet | documentation & design intent | README, `docs/*.md`, OpenAPI, `schema.sql`, runbooks, PDFs and URLs from `voyage.yml` (Notion, Confluence, Google Docs…) — classified as requirement / architecture / api / schema / runbook / readme / guide |
| 🎛 Control Room | configuration | `.env.example`, config json/yaml, compose environment, `process.env.X` / `os.environ[...]` references — secrets (`*SECRET*`, `*PASSWORD*`, `*TOKEN*`, `*KEY*`, DSNs with credentials) are always masked |
| 📦 Cargo Bay | data objects | OpenAPI schemas, DTOs / Request / Response / Event types, ORM entities, with their fields |
| 🗄 Storage Halls (databases) | tables | plates = columns (gold = primary key, green = foreign key), who reads/writes each table |
| 🚂 Topics (brokers) | topics / queues | producers → consumers |

## 6. Status language

| Status | Meaning | Visual |
|---|---|---|
| ok / Connected | has routes | normal |
| 🏝 LONELY ISLAND | no incoming and no outgoing dependency detected | dark brown building, warning post, dead trees, orange badge, listed on the world map overview |
| deprecated | name contains `old` / `legacy` / `deprecated` | grey building, badge |
| warning / error / offline / development / restricted | reserved for **Live Voyage** (v0.3+) | red / yellow / black tints |

## 7. Knowledge graph first

The 3D world is a projection of the **Software Knowledge Graph** (`.voyage/graph.json`): nodes `system, domain, service, module, class, function, endpoint, database, table, column, broker, topic, external, document, config, object` and edges `CONTAINS, HAS_ENDPOINT, HAS_OBJECT, HAS_TABLE, HAS_COLUMN, HAS_TOPIC, HAS_CONFIG, DEPENDS_ON, PRODUCES, CONSUMES, READS_WRITES, DOCUMENTED_BY, IMPORTS, CALLS`. The World Mapping Engine (`world/mapper.ts`) is a pure function graph → world; other projections (2D map, reports, AI explanations, runtime overlays) can be built on the same graph.

## 8. World Grammar V0.2 — Follow the Flow

| Software | Code.Voyage | Where you see it |
|---|---|---|
| Business flow (entry point → … → storage) | **Voyage** | Voyages list, Travel Guide, Player |
| Data object (DTO, schema, entity) | **Cargo** 📦 | glowing traveller in the world; Cargo objects in the voyage |
| Request | **Traveller / Cargo** | the object that departs from a door |
| Field | **Cargo attribute** | Journey Passport |
| Function call | **Internal path** | step transport "calls …" |
| Transformation (fields created / changed) | **Processing station** | step card GENERATED / CHANGED |
| DB write | **Storage** (`STORE → table`) | storage step, passport "Stored: table.column" |
| DB read | **Retrieval** (`RETRIEVE ← table`) | storage step |
| Async message | **Shipment** 🚂 | broker stop "shipment · topic" |
| Call chain | **Route** | trail lit up behind the cargo |
| Entry point | **Departure point** 🚪 | voyage origin |
| Result / final storage | **Destination** | voyage destination |
| Confidence | ● confirmed · ◐ likely · ○ AI/inferred · ? unknown | badges on voyages, steps, evidence |
| Evidence | **Why is this here?** | file:line, edge kind (ast / openapi / env / compose / sdk / import / inferred) |

Rules that stay true in V0.2: a stop exists only because a call, route, shipment or storage access was detected; example values are always labelled *Example data*; AI fills gaps and never invents architecture (evidence priority: AST → framework metadata → API/schema → static data flow → AI).
