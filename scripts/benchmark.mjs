import { performance } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import {
  createClient,
  readManifest,
  requireIsolated,
  verifyBenchmarkProject,
  requireUnusedFile,
} from "./benchmark-common.mjs";
import { collectMetadata } from "./benchmark-metadata.mjs";

requireIsolated();
await verifyBenchmarkProject();
const resultsPath =
  process.env.BENCH_RESULTS ?? "benchmarks/bulk-move-results.json";
await requireUnusedFile(resultsPath);
const base = process.env.BENCH_API_URL ?? "http://127.0.0.1:23000";
const url = new URL(base);
if (
  url.protocol !== "http:" ||
  url.hostname !== "127.0.0.1" ||
  Number(url.port) < 1024 ||
  Number(url.port) === 3000
)
  throw new Error("Refusing non-isolated benchmark API URL");
const manifest = await readManifest();
const db = createClient();
const docker = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const iso = () => new Date().toISOString();
const results = {
  startedAt: iso(),
  method: {
    loadConcurrencyPerWorkspace: 2,
    delayBetweenRequestsMs: 100,
    progressPollingMs: 300,
    baselineSeconds: 10,
    chunkSize: 200,
    chunkPaceMs: 25,
    workerConcurrency: 1,
    apiPoolSize: 10,
    workerPoolSize: 5,
    globalActiveLimit: 2,
    jobLeaseMs: 30000,
    recoveryIntervalMs: 30000,
  },
  seed: manifest,
};
async function api(path, workspace, options = {}) {
  const started = performance.now();
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: { "X-Workspace-Id": workspace, ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.text();
  return { status: res.status, body, ms: performance.now() - started };
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null;
}
function summary(samples, errors) {
  return {
    count: samples.length,
    errors,
    p50Ms: percentile(samples, 0.5),
    p95Ms: percentile(samples, 0.95),
    p99Ms: percentile(samples, 0.99),
    maxMs: samples.length ? Math.max(...samples) : null,
  };
}
function startLoad() {
  const stats = {
    same: { samples: [], errors: 0 },
    other: { samples: [], errors: 0 },
  };
  let active = true;
  async function loop(kind, workspace, stage) {
    while (active) {
      try {
        const response = await api(
          `/workspaces/${workspace}/opportunities?stageId=${stage}&limit=10`,
          workspace,
        );
        if (response.status === 200) stats[kind].samples.push(response.ms);
        else stats[kind].errors++;
      } catch {
        stats[kind].errors++;
      }
      if (active) await sleep(100);
    }
  }
  const tasks = [];
  for (let i = 0; i < 2; i++) {
    tasks.push(loop("same", manifest.largeWorkspaceId, manifest.sourceStageId));
    tasks.push(
      loop("other", manifest.smallWorkspaceIds[0], manifest.smallStageId),
    );
  }
  return async () => {
    active = false;
    await Promise.all(tasks);
    return {
      same: summary(stats.same.samples, stats.same.errors),
      other: summary(stats.other.samples, stats.other.errors),
    };
  };
}
async function progress(jobId) {
  const p = await api(
    `/workspaces/${manifest.largeWorkspaceId}/bulk-stage-moves/${jobId}`,
    manifest.largeWorkspaceId,
  );
  if (p.status !== 200) throw new Error(`Progress HTTP ${p.status}: ${p.body}`);
  return JSON.parse(p.body);
}
async function compose(action) {
  const args = [
    "compose",
    "--env-file",
    process.env.BENCH_ENV_FILE,
    "-p",
    "dealflow-benchmark",
    "-f",
    "compose.yaml",
    "-f",
    "compose.benchmark.yaml",
    ...action,
  ];
  await docker("docker", args, { cwd: process.cwd(), timeout: 30000 });
}
async function proof(jobId) {
  const sql = `SELECT count(*)::int AS items,
    count(*) FILTER (WHERE i.status='applied')::int AS applied,
    count(*) FILTER (WHERE i.status='pending')::int AS pending,
    count(*) FILTER (WHERE i.status='skipped_conflict')::int AS conflicts,
    count(*) FILTER (WHERE i.status='skipped_noop')::int AS noops,
    count(*) FILTER (WHERE i.status='failed')::int AS failed,
    count(*) FILTER (WHERE o.stage_id=$3 AND o.version=i.expected_version+1)::int AS final_stage_and_version,
    count(t.id)::int AS transitions,count(DISTINCT t.bulk_job_item_id)::int AS unique_transition_items
    FROM bulk_job_items i JOIN opportunities o ON o.workspace_id=i.workspace_id AND o.id=i.opportunity_id
    LEFT JOIN opportunity_transitions t ON t.workspace_id=i.workspace_id AND t.bulk_job_item_id=i.id
    WHERE i.workspace_id=$1 AND i.job_id=$2`;
  const row = (
    await db.query(sql, [
      manifest.largeWorkspaceId,
      jobId,
      manifest.destinationStageId,
    ])
  ).rows[0];
  const expected = {
    items: 50000,
    applied: 50000,
    pending: 0,
    conflicts: 0,
    noops: 0,
    failed: 0,
    final_stage_and_version: 50000,
    transitions: 50000,
    unique_transition_items: 50000,
  };
  if (Object.keys(expected).some((k) => row[k] !== expected[k]))
    throw new Error(`Correctness verification failed: ${JSON.stringify(row)}`);
  return row;
}
async function runJob(owner, killAt) {
  const stopLoad = startLoad();
  let load;
  try {
    const wallStart = performance.now();
    const submit = await api(
      `/workspaces/${manifest.largeWorkspaceId}/bulk-stage-moves`,
      manifest.largeWorkspaceId,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `benchmark-${owner}-${randomBytes(8).toString("hex")}`,
        },
        body: JSON.stringify({
          destinationStageId: manifest.destinationStageId,
          filters: { ownerId: owner },
        }),
      },
    );
    if (submit.status !== 202)
      throw new Error(`Submission HTTP ${submit.status}: ${submit.body}`);
    const accepted = JSON.parse(submit.body);
    if (accepted.totalItems !== 50000)
      throw new Error(
        `Expected 50000 snapshot items, got ${accepted.totalItems}`,
      );
    const id = accepted.jobId;
    let killed = false,
      killApplied = null,
      afterKill = null,
      killAtTime = null,
      restartAtTime = null,
      restartFinished = null,
      final;
    const deadline = performance.now() + 30 * 60 * 1000;
    while (performance.now() < deadline) {
      const p = await progress(id);
      if (killAt && !killed && p.applied >= killAt && p.pending > 0) {
        killApplied = p.applied;
        killAtTime = performance.now();
        await compose(["kill", "-s", "SIGKILL", "worker"]);
        afterKill = await progress(id);
        restartAtTime = performance.now();
        await compose(["start", "worker"]);
        restartFinished = performance.now();
        killed = true;
      }
      if (["failed", "completed_with_errors"].includes(p.status))
        throw new Error(`Bulk job ended ${p.status}: ${JSON.stringify(p)}`);
      if (p.status === "completed") {
        final = p;
        break;
      }
      await sleep(300);
    }
    const observedEnd = performance.now();
    if (!final) throw new Error(`Timed out waiting for job ${id}`);
    if (killAt && !killed)
      throw new Error(
        "Job finished before the worker could be killed at the requested threshold",
      );
    const processingSeconds =
      (Date.parse(final.completedAt) - Date.parse(final.startedAt)) / 1000;
    if (!(processingSeconds > 0))
      throw new Error("Invalid committed processing timestamps");
    const verified = await proof(id);
    load = await stopLoad();
    return {
      jobId: id,
      submissionMs: submit.ms,
      observedWallSeconds: (observedEnd - wallStart) / 1000,
      committedProcessingSeconds: processingSeconds,
      sustainedItemsPerSecond: final.applied / processingSeconds,
      progress: final,
      correctness: verified,
      interactive: load,
      ...(killAt
        ? {
            killApplied,
            committedAtKill: afterKill,
            killCommandAndObservationSeconds:
              (restartAtTime - killAtTime) / 1000,
            restartCommandSeconds: (restartFinished - restartAtTime) / 1000,
            restartToObservedCompletionSeconds:
              (observedEnd - restartAtTime) / 1000,
          }
        : {}),
    };
  } catch (error) {
    if (!load) await stopLoad();
    throw error;
  }
}
await db.connect();
try {
  results.environment = await collectMetadata(db, process.env.BENCH_ENV_FILE);
  const ready = await api("/health/ready", manifest.largeWorkspaceId);
  if (ready.status !== 200) throw new Error(`API not ready: ${ready.body}`);
  const config = await db.query(
    "SELECT name,setting,unit FROM pg_settings WHERE name IN ('shared_buffers','max_connections','work_mem','maintenance_work_mem','synchronous_commit','max_wal_size','fsync') ORDER BY name",
  );
  const cap = await db.query(
    "SELECT max_active FROM bulk_concurrency_policy WHERE singleton=true",
  );
  results.database = {
    version: (await db.query("SHOW server_version")).rows[0].server_version,
    settings: config.rows,
    globalActiveLimit: cap.rows[0].max_active,
  };
  const explain = await db.query(
    "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id,version FROM opportunities WHERE workspace_id=$1 AND owner_id=$2 ORDER BY id LIMIT 50001",
    [manifest.largeWorkspaceId, "bench-normal"],
  );
  results.snapshotSelectionPlan = explain.rows[0]["QUERY PLAN"][0];
  const warm = startLoad();
  await sleep(2000);
  await warm();
  const baseline = startLoad();
  await sleep(10000);
  results.baseline = await baseline();
  console.log("Baseline completed; starting uninterrupted 50,000-record job.");
  results.normal = await runJob("bench-normal");
  console.log("Uninterrupted job verified; starting recovery job.");
  results.recovery = await runJob("bench-recovery", 30000);
  const pending = await db.query(
    "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2 AND status='pending' ORDER BY id LIMIT 200",
    [manifest.largeWorkspaceId, results.recovery.jobId],
  );
  results.emptyPendingItemsPlan = pending.rows[0]["QUERY PLAN"][0];
  results.finishedAt = iso();
  await writeFile(resultsPath, JSON.stringify(results, null, 2) + "\n", {
    flag: "wx",
  });
  console.log(
    JSON.stringify(
      {
        baseline: results.baseline,
        normal: results.normal,
        recovery: results.recovery,
      },
      null,
      2,
    ),
  );
} finally {
  await db.end();
}
