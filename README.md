# Dealflow engine

A NestJS backend for safe asynchronous bulk opportunity stage moves, with recovery, resource controls, isolated large-scale seeding and measured performance benchmarks. PostgreSQL is intended as the durable source of truth; Redis and BullMQ are queue infrastructure.

## Live demo

The [interactive API documentation](https://dealflow-engine-production-2f31a05d.up.railway.app/docs) is hosted on Railway's trial. It may become unavailable when trial time or credits run out. This is a shared, unauthenticated demo: use synthetic data only, and expect its contents to change as people test it.

For the seeded workspace, use `workspaceId` and `X-Workspace-Id` both set to `1`; stage `1` is New and stage `2` is Qualified. In Swagger, expand `GET /workspaces/{workspaceId}/opportunities`, click **Try it out**, fill in the workspace ID and header, then execute. To try a bulk move, use the same workspace values and a new `Idempotency-Key` (for example `review-demo-001`) with `{"destinationStageId":"2","filters":{"stageId":"1","ownerId":"demo-owner"}}`. The response supplies a job ID; use it with the progress endpoint. Repeat the same request with the same key to retrieve the same job. Use a new key to perform a different move. Because the fixture is shared, a filter can match zero opportunities if they have already been moved; inspect the list or move them back using destination `1` and source stage `2`.

## Prerequisites

Node.js 24.15 or newer in the 24.x line, npm, and Docker with Compose and a running container engine. Do not point these commands at production data.

## One-command clean verification

With Node.js 24, npm, Docker Compose and a running Docker engine installed, run:

```sh
npm run verify:clean
```

The command copies the application into a temporary directory, builds a fresh isolated Compose project without publishing host ports, runs migrations, seeds a small workspace, exercises the API and worker, and runs the unit and real-container integration tests, lint and build. It installs dependencies in that temporary copy and needs access to package registries and Docker images. It removes only its own temporary Compose project, volumes and files when it exits. Existing local databases and `.env` are not used. The command expects a recent Docker Compose supporting `!reset` and `--wait`; Testcontainers needs access to the Docker socket.

## Local startup

```sh
test -f .env || cp .env.example .env
npm ci
npm run build
docker compose up --build
```

The sample password is for isolated local development only; set your own in `.env`. Compose supplies its service hostnames to the API and worker. Compose runs migrations to completion before starting the API and worker. The API listens at `http://localhost:3000` by default. When processing is enabled, the worker publishes outbox events and processes bulk jobs. Compose keeps PostgreSQL data in the `postgres_data` volume. `docker compose down` stops services without deleting that volume.

Hosted Redis services can supply `REDIS_USERNAME` and `REDIS_PASSWORD` in the API and worker environment; both are optional for local Redis. `scripts/seed-demo.mjs` provides an opt-in five-opportunity demo fixture when `DEMO_SEED_ENABLED=true`; run migrations before seeding. It creates a workspace named `Demo workspace` and prints its generated IDs. Use only synthetic data in a public demo: workspace headers are not authentication.

```sh
curl -s http://localhost:3000/health/live
# {"status":"ok"}
curl -s http://localhost:3000/health/ready
# {"status":"ok","postgres":"ok","redis":"ok"}
```

Readiness returns HTTP 503 when either dependency is unreachable. Liveness only checks whether the API can respond. OpenAPI is served at `http://localhost:3000/docs`.

To run processes directly after starting local PostgreSQL and Redis with the connection settings from `.env`, use `npm run migration:run`, `npm run start:api`, and in another terminal `npm run start:worker`. The migration runner loads `.env`, applies each outstanding migration in its own transaction, and exits. The initial baseline migration verifies the migration mechanism without creating domain tables; TypeORM maintains its migrations ledger. Never enable automatic schema synchronization as a substitute for reviewed migrations.

The optional `API_HOST_PORT`, `POSTGRES_HOST_PORT`, and `REDIS_HOST_PORT` settings control Compose host bindings; their defaults are 3000, 5432, and 6379. Change the curl port if you configure a different API host port. Configuration is in `.env.example`: the HTTP port; database host, port, database, username and password; separate API and worker pool maximums; and Redis host and port. All values are validated at startup. The pool limits are per process; they are not a distributed concurrency limit.

## Checks

```sh
npm test                    # unit tests; no containers
npm run test:integration    # real PostgreSQL and Redis via Testcontainers; requires Docker
npm run build
npx tsc --noEmit             # also checks test TypeScript
npm run lint
npm run format:check
```

Tests run Jest with Node's experimental VM modules option to load NestJS's ESM packages. The clean verification command above covers startup, a small seed and the test suite in a separate temporary environment.

At the final review on November 28, 2026, `npm audit --omit=dev` reported no known production dependency vulnerabilities; the full audit reported 23 moderate findings in development/test dependency chains. Audit results change as advisories and packages change. Suggested major-version changes require compatibility testing; they have not been applied automatically.

## Architecture and benchmarks

See `DESIGN.md` for the architecture and [BENCHMARKS.md](BENCHMARKS.md) for the measured results, limitations and isolated reproduction instructions.

## Opportunity APIs

The migration creates workspace, stage, opportunity and transition tables. There are deliberately no public workspace or stage management endpoints. After Compose starts, load the small development fixture:

```sh
docker compose exec -T postgres psql -U dealflow -d dealflow < scripts/seed-foundation.sql
```

The command prints the workspace and stage IDs. They are assigned by PostgreSQL and may differ between databases. In a fresh database they will normally be workspace `1`, New stage `1`, and Qualified stage `2`; verify the printed IDs before using the examples. IDs in URLs and the header are decimal strings, and JSON ID fields must be strings to preserve the full BIGINT range. The examples use the default API host port 3000; adjust it if you configured another port.

```sh
curl -X POST http://localhost:3000/workspaces/1/opportunities \
  -H 'Content-Type: application/json' -H 'X-Workspace-Id: 1' \
  -d '{"name":"Acme deal","stageId":"1","ownerId":"owner-1","status":"open","valueMinor":12500}'
```

The response has a string `id`, `workspaceId`, `stageId`, integer `version` (initially 1), integer `valueMinor`, and timestamps. Substitute the returned ID and fixture IDs below:

```sh
curl -X PATCH http://localhost:3000/workspaces/1/opportunities/OPPORTUNITY_ID/stage \
  -H 'Content-Type: application/json' -H 'X-Workspace-Id: 1' \
  -d '{"stageId":"2"}'

curl 'http://localhost:3000/workspaces/1/opportunities?stageId=2&limit=50' \
  -H 'X-Workspace-Id: 1'
```

The forward migration from the previous UUID-based schema preserves existing rows and relationships but assigns new numeric IDs, so old URLs and external references no longer work. It takes exclusive table locks and rewrites the affected tables; schedule downtime for any populated deployment and back up first. Its downgrade is intentionally unsupported because the original UUID mapping is not retained. The earlier migration is retained as migration history; the next migration produces the current BIGINT schema on both existing and fresh databases.

A move updates the version and records a transition in the same transaction. Moving to the current stage is a no-op. The list returns `{ "items": [...], "nextCursor": null }`; if `nextCursor` is non-null, provide it as `after` for the next page. Missing/mismatched workspace headers and invalid data return 400; unknown or cross-workspace resources return 404. Tenant headers are not authentication. Values are integer minor units and currency is assumed consistent within a workspace.

## Submit a bulk stage move

`POST /workspaces/:workspaceId/bulk-stage-moves` takes a required `Idempotency-Key` header. The client creates a new key for each intentional action and reuses it for retries. A key is 1–200 visible ASCII characters with no spaces, scoped to the workspace. Same key and normalized payload return the existing job with HTTP 202; same key with a different payload returns 409. Different keys create separate jobs. IDs are decimal strings.

```sh
curl -X POST http://localhost:3000/workspaces/1/bulk-stage-moves \
  -H 'Content-Type: application/json' \
  -H 'X-Workspace-Id: 1' \
  -H 'Idempotency-Key: local-demo-001' \
  -d '{"destinationStageId":"2","filters":{"stageId":"1","status":"open"}}'
```

Example response: `{"jobId":"1","status":"queued","totalItems":1}`. The job ID is generated by the database and may be different. The response reflects the captured snapshot, not completed moves. An empty selection returns `status: "completed"` and `totalItems: 0`. The outbox event is still written; the worker ignores an already completed job.

All filters are optional: `stageId`, `ownerId`, `status`, `minValueMinor`, `maxValueMinor`, `createdFrom`, `createdTo`. Value and date bounds are inclusive; dates must be UTC ISO-8601 timestamps ending in `Z`. More than 50,000 matches returns 422 and rolls back the submission. Each job, its items, key and outbox event are committed together. The response waits for snapshot materialization but not for stage updates.

**Current limitations:** recovery depends on PostgreSQL and at least one enabled worker/reconciler becoming available. Shared PostgreSQL and hardware still allow tenants to affect each other; latency and throughput must be measured. No exactly-once delivery claim is made.

## Outbox publisher and worker

The worker publishes due PostgreSQL outbox events to BullMQ and processes job items in transactions. A chunk locks the job, pending items and opportunities; applies version-matching moves; inserts transition history; and records outcomes atomically. Duplicate delivery is safe to retry. A matching version with the same target is `skipped_noop`; a version mismatch is `skipped_conflict`. Only items with a matching version and a different stage are moved. Failed queue attempts use exponential backoff (up to five attempts); after exhaustion the worker attempts to mark the job failed in PostgreSQL, leaving unprocessed items pending. If PostgreSQL is unavailable when a failure is recorded, the lease can expire and reconciliation can later redeliver unfinished work.

Worker settings in `.env`: `BULK_CHUNK_SIZE` (default 200, max 1000), `BULK_WORKER_CONCURRENCY` (default 1, per worker process), `OUTBOX_POLL_INTERVAL_MS` (default 1000) and `BULK_PROCESSING_ENABLED` (default true). When false, the worker starts but does not publish or process jobs. **Enabling it will also process previously queued jobs**, so inspect them before enabling. The worker concurrency setting is per process; the database separately enforces the global and per-workspace admission limits described below.

Verify worker behavior safely without touching local data using `npm run test:integration`: the worker tests use disposable PostgreSQL and Redis containers. Tests deliberately inject some failures, so error messages for those cases are expected. The publisher holds a database event lock while contacting Redis; publication retries are at-least-once. Reconciliation can republish unfinished work after Redis loses queue state, once a worker/reconciler is available.

## Committed progress and recovery

Poll a job with its workspace header:

```sh
curl 'http://localhost:3000/workspaces/1/bulk-stage-moves/1' -H 'X-Workspace-Id: 1'
```

The response includes `status`, `totalItems`, `applied`, `skippedConflict`, `skippedNoop`, `failed`, `pending`, `percentage`, timestamps, `lastHeartbeat`, `lastError`, and a lease with owner, generation, expiry and `expired`. Counts are derived from committed PostgreSQL item rows in one query. Percentage counts all terminal item outcomes; 100% means no items remain pending, not that every item was applied. An empty job is 100%. A failed job can have pending items and must not appear complete. A stale heartbeat or expired lease is a recovery signal, not proof the process is dead. A mismatched workspace returns 404.

Each worker claims a per-job lease, increments its generation, and validates the owner and generation under the job row lock before processing each chunk. It renews the lease as part of each chunk transaction. A replacement cannot take over a locked chunk; an older worker cannot commit another chunk after a new generation takes over. Recovery scans nonterminal jobs with missing or expired leases and inserts new outbox delivery events, even if an earlier event was marked published. Each recovery event gets a distinct queue ID. `BULK_LEASE_MS` and `BULK_RECOVERY_INTERVAL_MS` default to 30000 ms. A newly accepted job first becomes eligible for reconciliation after 30 seconds; subsequent attempts use the configured interval. Poll timing and the publisher add delay.

The integration suite kills an isolated worker after one committed chunk while another transaction is open, verifies rollback and resumes remaining work. It also clears and restarts an isolated test Redis before verifying redelivery, checks lease fencing, and verifies progress and workspace scoping. This is a small-data correctness test, not the 30,000/50,000 benchmark.

## Workspace isolation and pacing

A short PostgreSQL transaction uses an advisory lock to serialize admission checks across worker processes. It clears only expired leases whose job rows are not locked, then checks that the workspace has no other active lease and that the shared `bulk_concurrency_policy.max_active` limit has capacity. A partial unique index independently prevents two non-null job leases in one workspace. The default database-wide limit is **2**, while `BULK_WORKER_CONCURRENCY` is a separate per-process limit (default 1). All worker replicas must use this same PostgreSQL database and current admission code.

Each delivery processes at most one chunk and, if work remains, atomically checkpoints the items and releases its lease with status `queued`. BullMQ delays that delivery by `BULK_CHUNK_PACE_MS` (default 25 ms, 0–5000). When admission is busy, it delays by `BULK_RESOURCE_RETRY_MS` (default 100 ms), so a waiting job does not hold a worker slot. The next turn may be another workspace; this is cooperative fairness, not a strict round-robin or latency guarantee. Job status can alternate between `queued` and `running` between chunks; `startedAt` remains set. Reconciliation can redeliver if a process crashes between checkpoint and queue delay.

An administrator can inspect or change the shared cap (1–20) in PostgreSQL:

```sh
docker compose exec postgres psql -U dealflow -d dealflow -c 'SELECT max_active FROM bulk_concurrency_policy WHERE singleton=true'
# To change the cap, deliberately run an UPDATE against the intended database.
```

Lowering the cap does not interrupt existing chunks; the new cap controls subsequent admissions after active work drains. Separate API and worker pools limit connections per process, but replicas multiply their connection counts. Shared CPU, disk, database locks, connection pools and a large backlog can still affect interactive requests; no zero-impact or strict fairness guarantee is claimed. See `BENCHMARKS.md` for the measured same-workspace and cross-workspace p95/p99 and throughput, including limitations.

Before upgrading a deployment with old workers, stop/drain them and allow their leases to expire. The migration clears expired leases and adds the unique workspace index; it fails safely if multiple unexpired leases for one workspace still exist.
