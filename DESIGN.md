# Design

## Contract and storage

An opportunity belongs to a workspace and a stage. The API requires `X-Workspace-Id` to match the URL; tenant-scoped reads and writes use that ID, and composite foreign keys prevent cross-workspace references. The header is **not authentication**: a caller could claim another tenant. Primary keys are PostgreSQL BIGINT identities; IDs travel as decimal strings because JavaScript numbers cannot represent every BIGINT exactly. Monetary values are nonnegative integer minor units, assuming one consistent currency per workspace.

PostgreSQL owns opportunities, job state, idempotency, checkpoints, transitions, leases and outbox events. BullMQ and Redis deliver work; they are not the durable source of truth. The API and worker are separate NestJS processes with separately bounded database pools. Workspaces and stages are seeded rather than managed by public APIs.

## Submission, snapshot and idempotency

The client provides a workspace-scoped `Idempotency-Key`. The service normalizes the destination and filters, hashes them, and stores the key, hash and job reference with a unique `(workspace_id, key)` constraint. Same key and payload return the existing job; the same key with a different payload returns 409. Concurrent submissions race at the unique constraint; a loser discards its tentative job and reads the committed winner. Different keys represent different actions even if their payloads match. Keys are retained indefinitely here; deleting them would allow old retries to create new jobs.

One database transaction creates the job, key, outbox event and job items. A parameterized `INSERT ... SELECT` captures IDs and versions using one PostgreSQL statement snapshot. It reads at most 50,001 matches: over 50,000 causes a rollback and 422, while zero produces a completed job. New matches after the snapshot are excluded and captured records remain members even if they stop matching; their saved versions detect subsequent edits. This stable, explainable membership requires up to 50,001 writes before the API returns its handle. Thus the _moves_ are asynchronous, but acceptance is not instantaneous. The measured submission latency is reported separately in `BENCHMARKS.md`.

## Delivery, chunks and recovery

A worker-side publisher reads the transactional outbox, publishes to BullMQ and marks the event published. If it crashes after Redis accepts the message but before the database commits, delivery can repeat. Per-item checkpoints and a unique bulk-transition reference make repeated delivery safe; this is at-least-once delivery, not exactly-once messaging. The publisher holds a database transaction while contacting Redis, which is an operational trade-off.

By default a worker processes 200 pending items per transaction. It locks the job and relevant rows, validates its lease owner and generation, and atomically updates opportunity stages/versions, inserts transition history and marks each item applied, conflict or no-op. If the transaction fails, all changes in that chunk roll back; earlier committed chunks remain. Pending rows in PostgreSQL are the durable checkpoint, not an in-memory cursor. The partial index `bulk_job_items_pending_idx` on `(job_id, id) WHERE status = 'pending'` supports finding the next bounded batch without scanning completed items or using OFFSET.

A job lease has an owner, expiry and increasing generation; a committed chunk renews its heartbeat. A replacement cannot take a job while the old transaction holds its row lock, even if the expiry time has passed. Once it can claim the job, the new generation fences the old worker from further chunks. BullMQ retries worker failures with bounded exponential backoff. A database reconciler also rediscovers eligible nonterminal jobs after lost Redis data and creates a fresh delivery, even if an earlier event was marked published. Reconciliation requires PostgreSQL and an enabled worker; an unavailable database can delay recording a terminal failure. Jitter and a richer permanent-error classification are future improvements.

Progress counts are read from committed job items in PostgreSQL. Percentage is terminal items divided by total, including explicit conflicts and no-ops; it does not mean every opportunity moved. Job status, outcome counts, last error, heartbeat and lease expiry help distinguish outcomes, but a stale heartbeat is only a signal: it cannot prove whether a slow worker is dead. A failed job may have pending items and less than 100% progress.

## Concurrent edits

The snapshot records each opportunity's version. Manual and bulk moves lock the opportunity row and increment its version; the bulk update requires the captured version to match. If a manual move commits first, the bulk item becomes `skipped_conflict` and does not overwrite it. If bulk commits first, a later manual move sees the current stage and records its own transition. A manual request does not currently accept an expected version, so it does not protect a stale manual client from another earlier manual change. Opportunity update, transition insert and item checkpoint use the same transaction-scoped manager.

## Isolation and resource limits

A PostgreSQL advisory transaction lock serializes worker admission. A shared policy limits active job leases across worker processes, and a partial unique index allows at most one active lease per workspace. Expired leases are only cleared if their job row can be locked; busy deliveries are delayed rather than occupying a worker. Each nonterminal chunk releases its lease and delays its next turn, letting other jobs run. API and worker pools are separately bounded. These controls provide best-effort fairness, not strict round-robin or guaranteed zero interference: CPU, disk, database locks and connections remain shared. Multiple replicas must use the same admission code and database for the global cap to hold.

`(workspace_id, stage_id, id)` supports tenant-scoped keyset listing. The benchmark's owner-filter snapshot used a parallel sequential scan and sort; a dedicated owner index might help some distributions but would also cost storage and writes. Query plans, including a pending-item plan collected after completion when no items remained, are recorded in `benchmarks/bulk-move-results.json`; that empty result is not a loaded-queue performance claim.

## Scale, limitations and next steps

At 10x, a 500,000-item snapshot would amplify synchronous submission time, WAL, indexes and disk use; the 50,000 cap currently rejects it. Twenty million opportunities can make filter scans and sorts expensive depending on selectivity. These are likely bottlenecks, not measured failure thresholds. An asynchronous snapshot or partitioned materialization could reduce request latency but requires explicitly redefining when membership is frozen.

With another week, in order: (1) repeat multi-tenant load and failure tests and tune fairness, (2) add operational metrics and alerts, (3) define retention and repair tooling, (4) run scale experiments and add indexes based on plans. The implementation cannot guarantee another workspace is completely unaffected on shared infrastructure. The isolated measurements and their limits are in `BENCHMARKS.md`; the integration tests exercise duplicate submissions, transaction rollback, manual-edit races, worker termination and Redis-loss recovery.
