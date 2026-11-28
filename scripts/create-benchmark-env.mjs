import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
// A new project needs a new password; never overwrite a previous benchmark env.
const file = "/private/tmp/dealflow-benchmark.env";
const password = randomBytes(24).toString("hex");
const content =
  [
    "BENCH_ISOLATED=1",
    "BENCH_DB_HOST=127.0.0.1",
    "BENCH_DB_PORT=25432",
    "BENCH_DB_NAME=dealflow_benchmark",
    "BENCH_DB_USER=dealflow",
    `BENCH_DB_PASSWORD=${password}`,
    `DATABASE_PASSWORD=${password}`,
    "BENCH_COMPOSE_PROJECT=dealflow-benchmark",
    `BENCH_ENV_FILE=${file}`,
    "BENCH_API_URL=http://127.0.0.1:23000",
    "API_HOST_PORT=23000",
    "POSTGRES_HOST_PORT=25432",
    "REDIS_HOST_PORT=26379",
    "BENCH_MANIFEST=/private/tmp/dealflow-benchmark-manifest.json",
    "BENCH_RESULTS=/private/tmp/dealflow-benchmark-results.json",
  ].join("\n") + "\n";
await writeFile(file, content, { mode: 0o600, flag: "wx" });
console.log(`Created ${file} with owner-only permissions.`);
