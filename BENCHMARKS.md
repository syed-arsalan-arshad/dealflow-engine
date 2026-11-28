# Phase 7 benchmark

These are measurements from one local run on November 28, 2026, not a production capacity guarantee. The recorded summaries and query plans are in `benchmarks/phase7-results.json`; individual request samples were not retained. The environment details and empty-pending query plan were captured immediately after the measured run and are marked accordingly in the result file.

## Environment and dataset

- Apple M2, 8 logical CPUs, 16 GiB host memory, macOS 26.6.2; Docker Engine 29.9.3 with 8 CPUs and approximately 7.75 GiB available to its VM. Other host processes were not measured.
- PostgreSQL 17.12: `shared_buffers=128MB`, `max_connections=100`, `work_mem=4MB`, `maintenance_work_mem=64MB`, `max_wal_size=1GB`; `fsync` and `synchronous_commit` enabled. Redis 8.10.3 used `noeviction`, no maxmemory limit, AOF disabled and periodic snapshots enabled. Worker Node.js 24.22.3; load generator Node.js 24.16.0.
- One worker, concurrency 1, chunks of 200 with a 25 ms pace; global active-job cap 2; API and worker database pools 10 and 5 respectively. The job lease and recovery interval were 30 seconds.
- One large workspace with 500,000 opportunities across 12 unevenly populated stages, plus five smaller workspaces with 3,000 opportunities each. Created dates span approximately 18 months. Two disjoint owner filters each select exactly 50,000 records in the large workspace.
- The test used a dedicated Compose project, database, Redis instance, volume and host ports. The normal development database and its saved job were not used.

## Method

After a two-second warmup, two clients per workspace repeatedly requested the first 10 opportunities of a stage, waiting 100 ms after each response. We measured a ten-second idle baseline, then kept the same load running during each job. “Same workspace” is the workspace being moved; “other workspace” is one of the smaller workspaces. Latencies are end-to-end HTTP timings; p95 and p99 use the nearest-rank method and include successful requests only. Each group recorded zero failed requests. Job status was polled every 300 ms.

The first job moved 50,000 opportunities without interruption. For the second, the script sent SIGKILL to the benchmark worker after observing at least 30,000 applied items, checked committed progress, restarted the worker, and waited for completion. A delay between polling and killing meant 30,200 were committed at the time of the check. The kill occurred between chunks, with no active lease recorded; this is not evidence of an interruption in the middle of a transaction. The existing integration suite separately tests a worker killed inside a transaction.

After each job, SQL checks verified 50,000 applied items, correct destination and version, and 50,000 transitions associated with 50,000 distinct job items; there were no pending, conflict, no-op or failed items.

## Results

- Idle baseline, same workspace: 184 requests, p50 7.47 ms, p95 13.60 ms, p99 19.49 ms. Other workspace: 184 requests, p50 7.48 ms, p95 14.43 ms, p99 17.87 ms.
- Uninterrupted move: submission 549.94 ms; 27.04 seconds from submission to observed completion; 25.69 seconds between committed start and completion timestamps, or 1,946.66 items/second. Same-workspace interactive p95/p99: 17.86/21.29 ms (492 requests). Other-workspace p95/p99: 4.54/11.49 ms (524 requests).
- Interrupted move: submission 483.08 ms; 28.26 seconds from submission to observed completion; 27.05 seconds between committed start and completion timestamps, or 1,848.57 items/second including the restart. Same-workspace interactive p95/p99: 30.51/34.07 ms (462 requests). Other-workspace p95/p99: 3.58/5.69 ms (552 requests).
- In the recovery run, the kill and subsequent progress check took 0.27 seconds; the restart command took 0.71 seconds; 11.44 seconds elapsed from beginning the restart to observed completion. Progress polling affects the observed time. Time to the first resumed chunk was not measured.

These short, single-run measurements cannot prove tenant isolation or explain why the other-workspace latency was lower during the jobs than during the idle baseline. Cache warmth, scheduling and shared resources may affect the results; repeat runs and broader load patterns are needed before drawing capacity conclusions.

The recorded snapshot-selection `EXPLAIN ANALYZE` used a parallel sequential scan and sort, taking 35.90 ms on a warm cache. This measures the selection query only, not snapshot insertion or total submission latency. A separate pending-item query recorded after completion used `bulk_job_items_pending_idx` and took 0.029 ms with zero pending rows; that number does not represent a populated queue.

## Reproduce safely

From the repository root, ensure Docker is running, host ports 23000, 25432 and 26379 are free, and the `dealflow-benchmark` Compose project and its volume are not already in use. Create the benchmark environment only if the default path is unused; it generates an owner-only file with a random database password and refuses to overwrite an existing file. The seeder refuses a nonempty database or an existing manifest, and the benchmark refuses an existing results file. They also check Compose project labels and loopback port bindings. Starting the worker deliberately processes jobs in this separate benchmark database.

```sh
node scripts/create-benchmark-env.mjs
docker compose --env-file /private/tmp/dealflow-benchmark.env -p dealflow-benchmark -f compose.yaml -f compose.benchmark.yaml up --build -d
node --env-file=/private/tmp/dealflow-benchmark.env scripts/seed-benchmark.mjs
node --env-file=/private/tmp/dealflow-benchmark.env scripts/benchmark.mjs
docker compose --env-file /private/tmp/dealflow-benchmark.env -p dealflow-benchmark -f compose.yaml -f compose.benchmark.yaml stop
```

Generated manifest and results default to `/private/tmp/dealflow-benchmark-manifest.json` and `/private/tmp/dealflow-benchmark-results.json`; the committed result is the measured run described above. A repeat requires a fresh isolated database and unused output paths; preserve or deliberately remove only benchmark-specific files and volumes when you no longer need them. Stopping the project retains its data. Never use these scripts against a shared or production database.
