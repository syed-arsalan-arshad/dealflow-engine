# Dealflow engine

Phase 1 foundation implemented and verified locally. This is a NestJS backend intended to support safe asynchronous bulk opportunity stage moves. There are no opportunity APIs, bulk processor, seeding or benchmarks yet. PostgreSQL is intended as the durable source of truth; Redis and BullMQ are queue infrastructure.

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

Phase 2 adds the small opportunity API and transition history; later approved phases add bulk submission, background processing, recovery, isolation and real measurements. See `DESIGN.md` for the proposed architecture and `BENCHMARKS.md` for the measurement plan. No performance or durability claims have been measured yet.
