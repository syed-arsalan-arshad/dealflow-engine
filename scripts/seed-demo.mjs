import pg from "pg";

// Explicit opt-in: create only clearly labelled demo data in the configured DB.
if (process.env.DEMO_SEED_ENABLED !== "true") {
  throw new Error("Set DEMO_SEED_ENABLED=true to seed the demo workspace");
}
const db = new pg.Client({
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT),
  database: process.env.DATABASE_NAME,
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
});
await db.connect();
try {
  await db.query("BEGIN");
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtext('dealflow-demo-seed'))",
  );
  const existing = await db.query(
    "SELECT id FROM workspaces WHERE name=$1 ORDER BY id LIMIT 1",
    ["Demo workspace"],
  );
  const workspace =
    existing.rows[0]?.id ??
    (
      await db.query("INSERT INTO workspaces(name) VALUES ($1) RETURNING id", [
        "Demo workspace",
      ])
    ).rows[0].id;
  await db.query(
    "INSERT INTO stages(workspace_id,name,position) VALUES ($1,'New',0),($1,'Qualified',1) ON CONFLICT (workspace_id,position) DO NOTHING",
    [workspace],
  );
  const stages = (
    await db.query(
      "SELECT id,position FROM stages WHERE workspace_id=$1 AND position IN (0,1) ORDER BY position",
      [workspace],
    )
  ).rows;
  for (let n = 1; n <= 5; n++) {
    await db.query(
      `INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor)
      SELECT $1,$2,$3::varchar,'demo-owner','open',$4
      WHERE NOT EXISTS (SELECT 1 FROM opportunities WHERE workspace_id=$1 AND name=$3::varchar AND owner_id='demo-owner')`,
      [workspace, stages[0].id, `Demo opportunity ${n}`, n * 10000],
    );
  }
  await db.query("COMMIT");
  console.log(
    JSON.stringify({
      event: "demo_seed_complete",
      workspaceId: workspace,
      stages,
    }),
  );
} catch (error) {
  await db.query("ROLLBACK");
  throw error;
} finally {
  await db.end();
}
