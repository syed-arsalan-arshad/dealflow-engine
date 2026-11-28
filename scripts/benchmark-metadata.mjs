import { cpus, totalmem, platform, release } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
export async function collectMetadata(db, envFile) {
  const compose = [
    "compose",
    "--env-file",
    envFile,
    "-p",
    "dealflow-benchmark",
    "-f",
    "compose.yaml",
    "-f",
    "compose.benchmark.yaml",
    "exec",
    "-T",
  ];
  const call = async (args) =>
    (
      await exec("docker", args, { cwd: process.cwd(), timeout: 30000 })
    ).stdout.trim();
  const dockerInfo = await call([
    "info",
    "--format",
    "{{.NCPU}}|{{.MemTotal}}|{{.ServerVersion}}",
  ]);
  const [dockerCpus, dockerMemoryBytes, dockerServer] = dockerInfo.split("|");
  const nodeVersion = await call([...compose, "worker", "node", "--version"]);
  const redisVersion = await call([
    ...compose,
    "redis",
    "redis-server",
    "--version",
  ]);
  const redisRaw = await call([
    ...compose,
    "redis",
    "redis-cli",
    "--raw",
    "CONFIG",
    "GET",
    "maxmemory",
    "maxmemory-policy",
    "appendonly",
    "save",
  ]);
  const parts = redisRaw.split("\n"),
    redisConfig = {};
  for (let i = 0; i + 1 < parts.length; i += 2)
    redisConfig[parts[i]] = parts[i + 1];
  const settingsCode =
    "console.log(JSON.stringify({chunk:process.env.BULK_CHUNK_SIZE,pace:process.env.BULK_CHUNK_PACE_MS,workerConcurrency:process.env.BULK_WORKER_CONCURRENCY,apiPool:process.env.API_DB_POOL_SIZE,workerPool:process.env.WORKER_DB_POOL_SIZE,lease:process.env.BULK_LEASE_MS,recovery:process.env.BULK_RECOVERY_INTERVAL_MS,processingEnabled:process.env.BULK_PROCESSING_ENABLED}))";
  const workerSettings = JSON.parse(
    await call([...compose, "worker", "node", "-e", settingsCode]),
  );
  let macOSVersion = null;
  try {
    macOSVersion = (await exec("sw_vers", ["-productVersion"])).stdout.trim();
  } catch {}
  const smallCounts = (
    await db.query(
      "SELECT w.id,w.name,count(o.id)::int AS opportunities FROM workspaces w LEFT JOIN opportunities o ON o.workspace_id=w.id WHERE w.name LIKE 'Benchmark small %' GROUP BY w.id,w.name ORDER BY w.id",
    )
  ).rows;
  return {
    capturedAt: new Date().toISOString(),
    host: {
      platform: platform(),
      release: release(),
      macOSVersion,
      cpu: cpus()[0]?.model ?? "unknown",
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
      node: process.version,
    },
    docker: {
      serverVersion: dockerServer,
      logicalCpus: Number(dockerCpus),
      memoryBytes: Number(dockerMemoryBytes),
    },
    worker: { node: nodeVersion, settings: workerSettings },
    redis: { version: redisVersion, config: redisConfig },
    smallCounts,
  };
}
