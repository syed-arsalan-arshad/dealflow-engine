import pg from "pg";
import { readFile, access } from "node:fs/promises";

export async function requireUnusedFile(path) {
  try {
    await access(path);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(`Refusing to overwrite existing benchmark file: ${path}`);
}

export function requireIsolated() {
  if (
    process.env.BENCH_ISOLATED !== "1" ||
    process.env.BENCH_DB_NAME !== "dealflow_benchmark" ||
    process.env.BENCH_DB_HOST !== "127.0.0.1" ||
    process.env.BENCH_COMPOSE_PROJECT !== "dealflow-benchmark"
  ) {
    throw new Error(
      "Refusing to run: use the documented isolated dealflow-benchmark environment",
    );
  }
  const port = Number(process.env.BENCH_DB_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 5432)
    throw new Error("Refusing default or invalid benchmark database port");
  if (!process.env.BENCH_DB_PASSWORD || !process.env.BENCH_ENV_FILE)
    throw new Error("Missing benchmark connection configuration");
}
export function createClient() {
  requireIsolated();
  return new pg.Client({
    host: process.env.BENCH_DB_HOST,
    port: Number(process.env.BENCH_DB_PORT),
    database: process.env.BENCH_DB_NAME,
    user: process.env.BENCH_DB_USER ?? "dealflow",
    password: process.env.BENCH_DB_PASSWORD,
    application_name: "dealflow-benchmark",
  });
}
export async function readManifest() {
  return JSON.parse(
    await readFile(
      process.env.BENCH_MANIFEST ??
        "/private/tmp/dealflow-benchmark-manifest.json",
      "utf8",
    ),
  );
}

// Check Compose labels and host port mappings before touching the database or API.
export async function verifyBenchmarkProject() {
  requireIsolated();
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  const compose = [
    "compose",
    "--env-file",
    process.env.BENCH_ENV_FILE,
    "-p",
    "dealflow-benchmark",
    "-f",
    "compose.yaml",
    "-f",
    "compose.benchmark.yaml",
  ];
  const expected = [
    ["postgres", 5432, Number(process.env.BENCH_DB_PORT)],
    [
      "api",
      3000,
      Number(
        new URL(process.env.BENCH_API_URL ?? "http://127.0.0.1:23000").port,
      ),
    ],
  ];
  for (const [service, containerPort, hostPort] of expected) {
    const id = (
      await run("docker", [...compose, "ps", "-q", service], {
        cwd: process.cwd(),
      })
    ).stdout.trim();
    if (!id) throw new Error(`Benchmark ${service} container is not running`);
    const labels = (
      await run("docker", [
        "inspect",
        "--format",
        '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}',
        id,
      ])
    ).stdout.trim();
    const mapping = (
      await run("docker", ["port", id, `${containerPort}/tcp`])
    ).stdout.trim();
    if (
      labels !== `dealflow-benchmark|${service}` ||
      mapping !== `127.0.0.1:${hostPort}`
    )
      throw new Error(
        `Unexpected benchmark ${service} identity or host port; refusing to run`,
      );
  }
}
