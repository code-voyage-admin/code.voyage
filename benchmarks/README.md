# Code.Voyage Benchmarks

Benchmarks turn "the world looks about right" into numbers that can regress. Every suite is a
directory with a `suite.yml`, an optional `world.yml` (buildings / districts / roads that must exist)
and one YAML per **case** — a Voyage the engine must reconstruct from a repository, cold (no
`voyage.yml` hints), against a hand-written ground truth.

```bash
pnpm sample:petclinic          # clone the reference repo once
pnpm bench                     # run the PetClinic suite
pnpm bench -- --case B02 -v    # one case, verbose (prints every step)
pnpm bench -- --json           # machine readable
```

Exit code is 0 when the whole suite passes, 2 otherwise — wire it into CI.

## Suites

| Suite | Repo | Cases | Status |
|---|---|---|---|
| [PetClinic](petclinic/) — `Code.Voyage Benchmark — PetClinic` | [spring-petclinic-microservices](https://github.com/spring-petclinic/spring-petclinic-microservices) | B01 Find Owner ⭐ · B02 Add Visit ⭐⭐ · B03 Full Page Aggregate ⭐⭐⭐ | **100 %** (world 55/55) |

Planned (one per architecture style, so an analyzer upgrade can be measured across stacks):

| Id | Stack / style | What it stresses |
|---|---|---|
| B04 | Node.js REST | Express/Fastify routers, ORMs |
| B05 | Python FastAPI | decorators, SQLAlchemy, background tasks |
| B06 | Kafka event flow | produce → topic → consume, fan-out shipments |
| B07 | GraphQL | resolvers instead of doors |
| B08 | Go microservices | gin/chi, gRPC |
| — | Spring PetClinic **Modulith** | module boundaries + application events (event-driven analysis) |
| — | Spring PetClinic **GraphQL** | GraphQL over the same domain |

Recommended order for the standard test route: Microservices PetClinic → Modulith PetClinic → GraphQL PetClinic
(REST · modular events · GraphQL).

## What is scored

Per case (`packages/engine/src/bench/runner.ts`):

| Metric | Meaning |
|---|---|
| **Detected Nodes** | expected nodes found as steps of the voyage — a node is a building, a `Class.method`, or a table (DB step) |
| **Detected / Missing Edges** | expected edges: the `to` step's ancestor chain must contain a `from` step and the hop must use the expected transport (REST / INTERNAL / DB, `op: read|write`) |
| **False Edges** | building-level hops in the voyage that no expected edge allows + `forbidden` functions/buildings that appear |
| **Route Precision / Recall** | detected ÷ (detected + false) · detected ÷ expected |
| **Evidence Coverage** | matched steps that carry at least one evidence pointing to a source location |
| extra checks | `cargo` (Journey Passport: input/output object, fields, generated fields, where a field is created / stored), `branches` (fan-out vs. chain), `forbidden.writes` |

A case passes when the entry voyage is found, node recall ≥ 0.9, edge recall ≥ 0.9, false edges = 0,
evidence coverage = 1.0 and every extra check holds (thresholds in `suite.yml`). The suite score is the
mean of (precision, recall, node recall, evidence) over the cases — that is the bar printed at the end:

```
PetClinic Benchmark
████████████████████ 100%   PASS
```

## Ground-truth format

```yaml
id: B01
name: Find Owner
difficulty: 1
entry: { building: api-gateway, method: GET, path: /api/customer/owners/{ownerId} }
expected:
  nodes:
    - { id: gateway,   building: api-gateway }
    - { id: resource,  building: customers-service, function: OwnerResource.findOwner }
    - { id: repo,      building: customers-service, function: OwnerRepository.findById }
    - { id: db,        building: customers-service-db, table: owners }
  edges:
    - { from: gateway,  to: customers, transport: REST }
    - { from: resource, to: repo,      transport: INTERNAL }
    - { from: repo,     to: db,        transport: DB, op: read }
  transports: [REST, INTERNAL, DB]
  cargo: { input: Visit, fields: [petId, date, description], optionalGenerated: [id] }
  branches: { from: gateway, to: [customers, visits] }
forbidden:
  functions: [PetResource.*]
  buildings: [vets-service]
  writes: true
```

Building names match the service id / compose name / display name (case and `-`/`_` insensitive);
functions match `Class.method` with `*` globs; `entry.path` is compared with path parameters normalised.

## Writing a new suite

1. `mkdir benchmarks/<name>`; add `suite.yml` with `repo:` (relative) and `clone:`.
2. Write `world.yml` first — buildings, kinds, districts, roads that must / must not exist.
3. Add cases from easy to hard (⭐ read path → ⭐⭐ write path with cargo → ⭐⭐⭐ fan-out / events).
   Keep the ground truth honest to the code, not to the mental model — note the difference in the file
   header (see `petclinic/B03-full-page-aggregate.yml`).
4. Run `voyage bench benchmarks/<name> -v` and iterate on the analyzer until the bar is full.
