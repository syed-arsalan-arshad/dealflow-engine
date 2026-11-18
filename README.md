# Dealflow engine

Phase 3 bulk job submission implemented. This is a NestJS backend intended to support safe asynchronous bulk opportunity stage moves. The bulk publisher and processor, progress endpoint, large dataset seeding and benchmarks are not implemented yet. PostgreSQL is intended as the durable source of truth; Redis and BullMQ are queue infrastructure.

## Prerequisites

Node.js 24.15 or newer in the 24.x line, npm, and Docker with Compose and a running container engine. Do not point these commands at production data.

## Local startup

```sh
cp .env.example .env
npm ci
npm run build
docker compose up --build
```

The sample password is for isolated local development only; set your own in `.env`. Compose supplies its service hostnames to the API and worker. On startup the API applies migrations, then listens at `http://localhost:3000`. The worker connects to PostgreSQL and checks Redis but does not process jobs yet. Compose keeps PostgreSQL data in the `postgres_data` volume. `docker compose down` stops services without deleting that volume.

```sh
curl -s http://localhost:3000/health/live
# {"status":"ok"}
curl -s http://localhost:3000/health/ready
# {"status":"ok","postgres":"ok","redis":"ok"}
```

Readiness returns HTTP 503 when either dependency is unreachable. Liveness only checks whether the API can respond. OpenAPI is served at `http://localhost:3000/docs`. The API and dependencies were verified with Docker Compose on this machine using host port 13000.

To run processes directly after starting local PostgreSQL and Redis with the connection settings from `.env`, use `npm run migration:run`, `npm run start:api`, and in another terminal `npm run start:worker`. The migration runner loads `.env`, applies each outstanding migration in its own transaction, and exits. The initial baseline migration verifies the migration mechanism without creating domain tables; TypeORM maintains its migrations ledger. Never enable automatic schema synchronization as a substitute for reviewed migrations.

The optional `API_HOST_PORT`, `POSTGRES_HOST_PORT`, and `REDIS_HOST_PORT` settings control Compose host bindings; their defaults are 3000, 5432, and 6379. On this machine `.env` uses 13000, 15432, and 16379 because other services occupy ports 3000 and 6379. Change the curl port accordingly. Configuration is in `.env.example`: the HTTP port; database host, port, database, username and password; separate API and worker pool maximums; and Redis host and port. All values are validated at startup. The pool limits are per process; they are not a distributed concurrency limit.

## Checks

```sh
npm test                    # unit tests; no containers
npm run test:integration    # real PostgreSQL and Redis via Testcontainers; requires Docker
npm run build
npx tsc --noEmit             # also checks test TypeScript
npm run lint
npm run format:check
```

Tests run Jest with Node's experimental VM modules option to load NestJS's ESM packages. A full one-command clean-machine verification that seeds a small dataset is a later deliverable, because no domain or seed exists in Phase 1. The container integration suite and Compose startup, service communication, and baseline migration have now passed locally.

## What comes later

Later approved phases add background processing, progress reporting, recovery, isolation and real measurements. See `DESIGN.md` for the proposed architecture and `BENCHMARKS.md` for the measurement plan. No performance or durability claims have been measured yet.

## Phase 2: opportunity APIs

The migration creates workspace, stage, opportunity and transition tables. There are deliberately no public workspace or stage management endpoints. After Compose starts, load the small development fixture:

```sh
docker compose -p dealflow-phase1 exec -T postgres psql -U dealflow -d dealflow < scripts/seed-foundation.sql
```

The command prints the workspace and stage IDs. They are assigned by PostgreSQL and may differ between databases. In a fresh database they will normally be workspace `1`, New stage `1`, and Qualified stage `2`; verify the printed IDs before using the examples. IDs in URLs and the header are decimal strings, and JSON ID fields must be strings to preserve the full BIGINT range. Set the base URL according to your configured host port; this machine uses `http://localhost:13000`.

```sh
curl -X POST http://localhost:13000/workspaces/1/opportunities \
  -H 'Content-Type: application/json' -H 'X-Workspace-Id: 1' \
  -d '{"name":"Acme deal","stageId":"1","ownerId":"owner-1","status":"open","valueMinor":12500}'
```

The response has a string `id`, `workspaceId`, `stageId`, integer `version` (initially 1), integer `valueMinor`, and timestamps. Substitute the returned ID and fixture IDs below:

```sh
curl -X PATCH http://localhost:13000/workspaces/1/opportunities/OPPORTUNITY_ID/stage \
  -H 'Content-Type: application/json' -H 'X-Workspace-Id: 1' \
  -d '{"stageId":"2"}'

curl 'http://localhost:13000/workspaces/1/opportunities?stageId=2&limit=50' \
  -H 'X-Workspace-Id: 1'
```

The forward migration from the previous UUID-based Phase 2 schema preserves existing rows and relationships but assigns new numeric IDs, so old URLs and external references no longer work. It takes exclusive table locks and rewrites the affected tables; schedule downtime for any populated deployment and back up first. Its downgrade is intentionally unsupported because the original UUID mapping is not retained. The earlier migration is retained as migration history; the next migration produces the current BIGINT schema on both existing and fresh databases.

A move updates the version and records a transition in the same transaction. Moving to the current stage is a no-op. The list returns `{ "items": [...], "nextCursor": null }`; if `nextCursor` is non-null, provide it as `after` for the next page. Missing/mismatched workspace headers and invalid data return 400; unknown or cross-workspace resources return 404. Tenant headers are not authentication. Values are integer minor units and currency is assumed consistent within a workspace.

## Phase 3: submit a bulk stage move

`POST /workspaces/:workspaceId/bulk-stage-moves` takes a required `Idempotency-Key` header. The client creates a new key for each intentional action and reuses it for retries. A key is 1–200 visible ASCII characters with no spaces, scoped to the workspace. Same key and normalized payload return the existing job with HTTP 202; same key with a different payload returns 409. Different keys create separate jobs. IDs are decimal strings.

```sh
curl -X POST http://localhost:13000/workspaces/1/bulk-stage-moves \
  -H 'Content-Type: application/json' \
  -H 'X-Workspace-Id: 1' \
  -H 'Idempotency-Key: local-demo-001' \
  -d '{"destinationStageId":"2","filters":{"stageId":"1","status":"open"}}'
```

Example response: `{"jobId":"1","status":"queued","totalItems":1}`. The job ID is generated by the database and may be different. The response reflects the captured snapshot, not completed moves. An empty selection returns `status: "completed"` and `totalItems: 0`. The current design still writes an outbox event for that empty job; the future consumer must treat an already completed job as a no-op.

All filters are optional: `stageId`, `ownerId`, `status`, `minValueMinor`, `maxValueMinor`, `createdFrom`, `createdTo`. Value and date bounds are inclusive; dates must be UTC ISO-8601 timestamps ending in `Z`. More than 50,000 matches returns 422 and rolls back the submission. Each job, its items, key and outbox event are committed together. The response waits for snapshot materialization but not for stage updates.

**Phase 3 limitation:** there is no outbox publisher, worker processor or progress endpoint yet. Non-empty jobs remain queued and opportunities are not moved. Queue delivery, crash recovery and worker idempotency are later phases; no exactly-once claim is made.
