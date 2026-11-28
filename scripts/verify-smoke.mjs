import pg from "pg";
import assert from "node:assert/strict";

const db = new pg.Client({
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT),
  database: process.env.DATABASE_NAME,
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
});
await db.connect();
try {
  const rows = (
    await db.query(
      "SELECT w.id AS workspace_id,s.id AS stage_id,s.position FROM workspaces w JOIN stages s ON s.workspace_id=w.id WHERE w.name='Example workspace' ORDER BY s.position",
    )
  ).rows;
  assert.equal(rows.length, 2);
  const workspace = rows[0].workspace_id,
    first = rows[0].stage_id,
    second = rows[1].stage_id;
  async function request(path, method = "GET", body, extra = {}) {
    const response = await fetch("http://127.0.0.1:3000" + path, {
      method,
      headers: {
        "X-Workspace-Id": workspace,
        "Content-Type": "application/json",
        ...extra,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok)
      throw new Error(
        `${method} ${path}: ${response.status} ${JSON.stringify(data)}`,
      );
    return data;
  }
  const readyDeadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < readyDeadline) {
    try {
      await request("/health/ready");
      ready = true;
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  assert(ready, "Timed out waiting for the API readiness endpoint");
  const base = `/workspaces/${workspace}`;
  const opportunity = await request(`${base}/opportunities`, "POST", {
    name: "Verification deal",
    stageId: first,
    ownerId: "verify",
    status: "open",
    valueMinor: 100,
  });
  await request(`${base}/opportunities/${opportunity.id}/stage`, "PATCH", {
    stageId: second,
  });
  const listed = await request(
    `${base}/opportunities?stageId=${second}&limit=10`,
  );
  assert(listed.items.some((item) => item.id === opportunity.id));
  const submitted = await request(
    `${base}/bulk-stage-moves`,
    "POST",
    { destinationStageId: first, filters: { ownerId: "verify" } },
    { "Idempotency-Key": "clean-verification" },
  );
  assert.equal(submitted.totalItems, 1);
  const deadline = Date.now() + 30000;
  let completed = false;
  while (Date.now() < deadline) {
    const progress = await request(
      `${base}/bulk-stage-moves/${submitted.jobId}`,
    );
    if (progress.status === "completed") {
      assert.equal(progress.applied, 1);
      completed = true;
      break;
    }
    if (["failed", "completed_with_errors"].includes(progress.status))
      throw new Error(`Job failed: ${JSON.stringify(progress)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(completed, "Timed out waiting for the worker");
  const proof = (
    await db.query(
      "SELECT stage_id,version FROM opportunities WHERE workspace_id=$1 AND id=$2",
      [workspace, opportunity.id],
    )
  ).rows[0];
  assert.equal(proof.stage_id, first);
  assert.equal(proof.version, "3");
  const transitions = (
    await db.query(
      "SELECT count(*)::int AS n FROM opportunity_transitions WHERE workspace_id=$1 AND opportunity_id=$2",
      [workspace, opportunity.id],
    )
  ).rows[0].n;
  assert.equal(transitions, 2);
  console.log("API, worker, committed move and transition history verified.");
} finally {
  await db.end();
}
