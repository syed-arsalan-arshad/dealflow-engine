import { BulkRecovery1795564800000 } from "../../src/infrastructure/database/migrations/1795564800000-BulkRecovery";
import "reflect-metadata";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import { DataSource } from "typeorm";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { OpportunityFoundation1795132800000 } from "../../src/infrastructure/database/migrations/1795132800000-OpportunityFoundation";
import { BigintIdentities1795219200000 } from "../../src/infrastructure/database/migrations/1795219200000-BigintIdentities";
import { BulkSubmission1795392000000 } from "../../src/infrastructure/database/migrations/1795392000000-BulkSubmission";
import { OutboxRepository } from "../../src/infrastructure/outbox/outbox.repository";

let ws: string,
  other: string,
  source: string,
  destination: string,
  otherStage: string;
describe("bulk job submission", () => {
  let postgres: StartedPostgreSqlContainer,
    redis: StartedTestContainer,
    app: INestApplication,
    db: DataSource;
  const originalEnv = { ...process.env };
  beforeAll(async () => {
    postgres = await new PostgreSqlContainer("postgres:17-alpine").start();
    redis = await new GenericContainer("redis:8-alpine")
      .withExposedPorts(6379)
      .start();
    Object.assign(process.env, {
      NODE_ENV: "test",
      PORT: "3000",
      DATABASE_HOST: postgres.getHost(),
      DATABASE_PORT: String(postgres.getPort()),
      DATABASE_NAME: postgres.getDatabase(),
      DATABASE_USER: postgres.getUsername(),
      DATABASE_PASSWORD: postgres.getPassword(),
      API_DB_POOL_SIZE: "6",
      WORKER_DB_POOL_SIZE: "2",
      REDIS_HOST: redis.getHost(),
      REDIS_PORT: String(redis.getMappedPort(6379)),
    });
    const module = await Test.createTestingModule({
      imports: [AppModule.forRole("api")],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    db = app.get(DataSource);
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await new OpportunityFoundation1795132800000().up(runner);
      await new BigintIdentities1795219200000().up(runner);
      await new BulkSubmission1795392000000().up(runner);
      await new BulkRecovery1795564800000().up(runner);
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
    const workspaces = (await db.query(
      "INSERT INTO workspaces(name) VALUES ('bulk one'),('bulk two') RETURNING id",
    )) as { id: string }[];
    ws = workspaces[0].id;
    other = workspaces[1].id;
    const stages = (await db.query(
      "INSERT INTO stages(workspace_id,name,position) VALUES ($1,'source',0),($1,'destination',1),($2,'other',0) RETURNING id",
      [ws, other],
    )) as { id: string }[];
    source = stages[0].id;
    destination = stages[1].id;
    otherStage = stages[2].id;
  });
  afterAll(async () => {
    if (app) await app.close();
    if (redis) await redis.stop();
    if (postgres) await postgres.stop();
    process.env = originalEnv;
  });
  const url = () => `/workspaces/${ws}/bulk-stage-moves`;
  const body = () => ({
    destinationStageId: destination,
    filters: {
      stageId: source,
      ownerId: "snapshot-owner",
      status: "open",
      minValueMinor: 100,
      maxValueMinor: 200,
      createdFrom: "2025-01-01T00:00:00Z",
      createdTo: "2025-12-31T23:59:59Z",
    },
  });
  function submit(key: string, data: object = body()) {
    return request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", ws)
      .set("Idempotency-Key", key)
      .send(data);
  }
  it("captures the fixed, tenant-scoped filter membership and versions atomically", async () => {
    const rows = (await db.query(
      `INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor,created_at,version) VALUES
      ($1,$2,'included','snapshot-owner','open',150,'2025-06-01T00:00:00Z',4),
      ($1,$2,'wrong-value','snapshot-owner','open',201,'2025-06-01T00:00:00Z',1),
      ($1,$2,'wrong-date','snapshot-owner','open',150,'2024-06-01T00:00:00Z',1),
      ($1,$2,'wrong-status','snapshot-owner','won',150,'2025-06-01T00:00:00Z',1),
      ($1,$2,'wrong-owner','another','open',150,'2025-06-01T00:00:00Z',1),
      ($3,$4,'other-tenant','snapshot-owner','open',150,'2025-06-01T00:00:00Z',1) RETURNING id`,
      [ws, source, other, otherStage],
    )) as { id: string }[];
    const result = await submit("snapshot-1").expect(202);
    expect(result.body).toMatchObject({ status: "queued", totalItems: 1 });
    const jobId = result.body.jobId as string;
    const items = await db.query(
      "SELECT opportunity_id, expected_version, status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
      [ws, jobId],
    );
    expect(items).toEqual([
      { opportunity_id: rows[0].id, expected_version: "4", status: "pending" },
    ]);
    expect(
      await db.query(
        "SELECT id FROM outbox_events WHERE workspace_id=$1 AND job_id=$2",
        [ws, jobId],
      ),
    ).toHaveLength(1);
    expect(
      await db.query(
        "SELECT id FROM idempotency_keys WHERE workspace_id=$1 AND job_id=$2",
        [ws, jobId],
      ),
    ).toHaveLength(1);
    await db.query(
      "UPDATE opportunities SET owner_id='changed', version=version+1 WHERE workspace_id=$1 AND id=$2",
      [ws, rows[0].id],
    );
    await db.query(
      "INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor,created_at) VALUES ($1,$2,'new','snapshot-owner','open',150,'2025-06-01T00:00:00Z')",
      [ws, source],
    );
    expect(
      await db.query(
        "SELECT opportunity_id, expected_version, status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
        [ws, jobId],
      ),
    ).toEqual(items);
  });
  it("returns the same job on retries and conflicts on a different payload", async () => {
    const a = await submit("retry-1").expect(202);
    const b = await submit("retry-1", {
      filters: {
        createdTo: "2025-12-31T23:59:59.000Z",
        createdFrom: "2025-01-01T00:00:00.000Z",
        maxValueMinor: 200,
        minValueMinor: 100,
        status: "open",
        ownerId: "snapshot-owner",
        stageId: source,
      },
      destinationStageId: destination,
    }).expect(202);
    expect(b.body.jobId).toBe(a.body.jobId);
    await submit("retry-1", { ...body(), filters: { stageId: source } }).expect(
      409,
    );
    await submit("retry-1", {
      destinationStageId: "9223372036854775807",
    }).expect(409);
    const c = await submit("retry-2").expect(202);
    expect(c.body.jobId).not.toBe(a.body.jobId);
  });
  it("creates only one job for concurrent identical submissions", async () => {
    const [a, b] = await Promise.all([submit("race-1"), submit("race-1")]);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(a.body.jobId).toBe(b.body.jobId);
    expect(
      await db.query(
        "SELECT id FROM idempotency_keys WHERE workspace_id=$1 AND key=$2",
        [ws, "race-1"],
      ),
    ).toHaveLength(1);
    expect(
      await db.query(
        "SELECT id FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
        [ws, a.body.jobId],
      ),
    ).toHaveLength(1);
    expect(
      await db.query(
        "SELECT id FROM outbox_events WHERE workspace_id=$1 AND job_id=$2",
        [ws, a.body.jobId],
      ),
    ).toHaveLength(1);
  });
  it("returns 409 for one of two concurrent different requests using one key", async () => {
    const [a, b] = await Promise.all([
      submit("race-different", body()),
      submit("race-different", {
        destinationStageId: destination,
        filters: { ownerId: "another" },
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(
      await db.query(
        "SELECT id FROM idempotency_keys WHERE workspace_id=$1 AND key=$2",
        [ws, "race-different"],
      ),
    ).toHaveLength(1);
  });
  it("rolls back speculative job, items and idempotency on outbox failure", async () => {
    const before = await db.query(
      "SELECT count(*)::int AS n FROM bulk_jobs WHERE workspace_id=$1",
      [ws],
    );
    const spy = jest
      .spyOn(app.get(OutboxRepository), "create")
      .mockRejectedValueOnce(new Error("injected outbox failure"));
    try {
      await submit("rollback-1").expect(500);
    } finally {
      spy.mockRestore();
    }
    expect(
      await db.query(
        "SELECT count(*)::int AS n FROM bulk_jobs WHERE workspace_id=$1",
        [ws],
      ),
    ).toEqual(before);
    expect(
      await db.query(
        "SELECT id FROM idempotency_keys WHERE workspace_id=$1 AND key=$2",
        [ws, "rollback-1"],
      ),
    ).toHaveLength(0);
    await submit("rollback-1").expect(202);
  });
  it("validates keys, filters, stage ownership and tenant scoping", async () => {
    await request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", ws)
      .send(body())
      .expect(400);
    await submit("bad key").expect(400);
    await submit("bad-range", {
      destinationStageId: destination,
      filters: { minValueMinor: 20, maxValueMinor: 10 },
    }).expect(400);
    await submit("bad-date", {
      destinationStageId: destination,
      filters: { createdFrom: "2025-01-01" },
    }).expect(400);
    await submit("wrong-stage", { destinationStageId: otherStage }).expect(404);
    await submit("wrong-source", {
      destinationStageId: destination,
      filters: { stageId: otherStage },
    }).expect(404);
    await request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", other)
      .set("Idempotency-Key", "bad-tenant")
      .send(body())
      .expect(400);
    const separate = await request(app.getHttpServer())
      .post(`/workspaces/${other}/bulk-stage-moves`)
      .set("X-Workspace-Id", other)
      .set("Idempotency-Key", "retry-1")
      .send({ destinationStageId: otherStage, filters: { ownerId: "none" } })
      .expect(202);
    expect(separate.body).toMatchObject({ status: "completed", totalItems: 0 });
  });
  it("rejects over 50000 matches and rolls back every submission record", async () => {
    await db.query(
      `INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) SELECT $1,$2,'limit-'||g,'limit-owner','open',1 FROM generate_series(1,50001) g`,
      [ws, source],
    );
    const countsBefore = await db.query(
      "SELECT (SELECT count(*) FROM bulk_jobs WHERE workspace_id=$1)::int AS jobs, (SELECT count(*) FROM bulk_job_items WHERE workspace_id=$1)::int AS items, (SELECT count(*) FROM outbox_events WHERE workspace_id=$1)::int AS events",
      [ws],
    );
    await submit("limit-1", {
      destinationStageId: destination,
      filters: { ownerId: "limit-owner" },
    }).expect(422);
    expect(
      await db.query(
        "SELECT (SELECT count(*) FROM bulk_jobs WHERE workspace_id=$1)::int AS jobs, (SELECT count(*) FROM bulk_job_items WHERE workspace_id=$1)::int AS items, (SELECT count(*) FROM outbox_events WHERE workspace_id=$1)::int AS events",
        [ws],
      ),
    ).toEqual(countsBefore);
    expect(
      await db.query(
        "SELECT id FROM idempotency_keys WHERE workspace_id=$1 AND key=$2",
        [ws, "limit-1"],
      ),
    ).toHaveLength(0);
    // Exactly 50,000 matches are accepted; the 50,001st was never silently truncated.
    await db.query(
      "DELETE FROM opportunities WHERE workspace_id=$1 AND id=(SELECT max(id) FROM opportunities WHERE workspace_id=$1 AND owner_id=$2)",
      [ws, "limit-owner"],
    );
    const accepted = await submit("limit-exact", {
      destinationStageId: destination,
      filters: { ownerId: "limit-owner" },
    }).expect(202);
    expect(accepted.body).toMatchObject({
      status: "queued",
      totalItems: 50000,
    });
    const counts = await db.query(
      "SELECT count(*)::int AS n FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
      [ws, accepted.body.jobId],
    );
    expect(counts).toEqual([{ n: 50000 }]);
  });
});
