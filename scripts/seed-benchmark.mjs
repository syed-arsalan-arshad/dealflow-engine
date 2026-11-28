import { performance } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import {
  createClient,
  verifyBenchmarkProject,
  requireUnusedFile,
} from "./benchmark-common.mjs";

await verifyBenchmarkProject();
const manifestPath =
  process.env.BENCH_MANIFEST ?? "/private/tmp/dealflow-benchmark-manifest.json";
await requireUnusedFile(manifestPath);
const db = createClient();
const started = performance.now();
await db.connect();
try {
  const existing = await db.query("SELECT count(*)::int AS n FROM workspaces");
  if (existing.rows[0].n !== 0)
    throw new Error(
      "Refusing to seed: benchmark database is not empty. Use a fresh isolated project/volume.",
    );
  await db.query("BEGIN");
  const workspaces = (
    await db.query(
      "INSERT INTO workspaces(name) SELECT CASE WHEN n=0 THEN 'Benchmark large' ELSE 'Benchmark small '||n END FROM generate_series(0,5) n RETURNING id,name",
    )
  ).rows;
  const large = workspaces[0].id;
  await db.query(
    "INSERT INTO stages(workspace_id,name,position) SELECT w.id,'Stage '||n,n-1 FROM workspaces w CROSS JOIN generate_series(1,12) n WHERE w.id=ANY($1::bigint[])",
    [workspaces.map((w) => w.id)],
  );
  await db.query(
    `INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor,created_at,updated_at)
    SELECT $1, s.id, 'Large deal '||g,
      CASE WHEN g<=50000 THEN 'bench-normal' WHEN g<=100000 THEN 'bench-recovery' ELSE 'owner-'||(g%50) END,
      CASE WHEN g<=100000 THEN 'open' ELSE (ARRAY['open','won','lost','abandoned'])[(g%4)+1] END,
      ((g*97)%10000000)::bigint,
      date_trunc('day',now())-((g%548)*interval '1 day'),date_trunc('day',now())-((g%548)*interval '1 day')
    FROM generate_series(1,500000) g
    JOIN stages s ON s.workspace_id=$1 AND s.position=CASE
      WHEN g<=100000 THEN 0 WHEN g%100<35 THEN 0 WHEN g%100<50 THEN 1 WHEN g%100<61 THEN 2 WHEN g%100<70 THEN 3
      WHEN g%100<77 THEN 4 WHEN g%100<83 THEN 5 WHEN g%100<88 THEN 6 WHEN g%100<92 THEN 7 WHEN g%100<95 THEN 8
      WHEN g%100<97 THEN 9 WHEN g%100<99 THEN 10 ELSE 11 END`,
    [large],
  );
  const small = workspaces.slice(1).map((w) => w.id);
  await db.query(
    `INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor,created_at,updated_at)
    SELECT w.id,s.id,'Small deal '||g,'owner-'||(g%10),(ARRAY['open','won','lost','abandoned'])[(g%4)+1],((g*37)%1000000)::bigint,
      date_trunc('day',now())-((g%548)*interval '1 day'),date_trunc('day',now())-((g%548)*interval '1 day')
    FROM unnest($1::bigint[]) w(id) CROSS JOIN generate_series(1,3000) g JOIN stages s ON s.workspace_id=w.id AND s.position=(g%12)`,
    [small],
  );
  await db.query("COMMIT");
  await db.query("ANALYZE opportunities");
  const stageRows = (
    await db.query(
      "SELECT id,position FROM stages WHERE workspace_id=$1 ORDER BY position",
      [large],
    )
  ).rows;
  const smallStage = (
    await db.query(
      "SELECT id FROM stages WHERE workspace_id=$1 AND position=0",
      [small[0]],
    )
  ).rows[0].id;
  const distributions = (
    await db.query(
      "SELECT s.position,count(o.id)::int AS count FROM stages s LEFT JOIN opportunities o ON o.workspace_id=s.workspace_id AND o.stage_id=s.id WHERE s.workspace_id=$1 GROUP BY s.position ORDER BY s.position",
      [large],
    )
  ).rows;
  const range = (
    await db.query(
      "SELECT count(*)::int AS n,min(created_at) AS oldest,max(created_at) AS newest FROM opportunities WHERE workspace_id=$1",
      [large],
    )
  ).rows[0];
  const cohort = (
    await db.query(
      "SELECT owner_id,count(*)::int AS n FROM opportunities WHERE workspace_id=$1 AND owner_id IN ('bench-normal','bench-recovery') GROUP BY owner_id ORDER BY owner_id",
      [large],
    )
  ).rows;
  if (
    range.n !== 500000 ||
    cohort.length !== 2 ||
    cohort.some((r) => r.n !== 50000)
  )
    throw new Error("Seed verification failed");
  const smallCounts = (
    await db.query(
      "SELECT workspace_id,count(*)::int AS n FROM opportunities WHERE workspace_id=ANY($1::bigint[]) GROUP BY workspace_id ORDER BY workspace_id",
      [small],
    )
  ).rows;
  if (smallCounts.length !== 5 || smallCounts.some((row) => row.n !== 3000))
    throw new Error("Small workspace counts do not match the expected seed");
  const manifest = {
    largeWorkspaceId: large,
    smallWorkspaceIds: small,
    sourceStageId: stageRows[0].id,
    destinationStageId: stageRows[11].id,
    smallStageId: smallStage,
    largeCount: range.n,
    smallCountEach: 3000,
    smallCounts,
    stageDistribution: distributions,
    createdRange: { oldest: range.oldest, newest: range.newest },
    cohorts: cohort,
    seedSeconds: (performance.now() - started) / 1000,
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", {
    flag: "wx",
  });
  console.log(JSON.stringify(manifest, null, 2));
} catch (error) {
  try {
    await db.query("ROLLBACK");
  } catch {}
  throw error;
} finally {
  await db.end();
}
