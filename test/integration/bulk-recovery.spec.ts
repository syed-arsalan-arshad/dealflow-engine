import { BulkIsolation1795651200000 } from "../../src/infrastructure/database/migrations/1795651200000-BulkIsolation";
import "reflect-metadata";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import { DataSource } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { BulkProcessorService } from "../../src/modules/bulk-jobs/processors/bulk-processor.service";
import { BulkRecoveryRepository } from "../../src/modules/bulk-jobs/repositories/bulk-recovery.repository";
import { BulkProcessingRepository } from "../../src/modules/bulk-jobs/repositories/bulk-processing.repository";
import request from "supertest";
import { spawn, ChildProcess } from "node:child_process";
import { once } from "node:events";
import { Queue } from "bullmq";
import { AppModule } from "../../src/app.module";
import { OpportunityFoundation1795132800000 } from "../../src/infrastructure/database/migrations/1795132800000-OpportunityFoundation";
import { BigintIdentities1795219200000 } from "../../src/infrastructure/database/migrations/1795219200000-BigintIdentities";
import { BulkSubmission1795392000000 } from "../../src/infrastructure/database/migrations/1795392000000-BulkSubmission";
import { BulkTransitions1795478400000 } from "../../src/infrastructure/database/migrations/1795478400000-BulkTransitions";
import { BulkRecovery1795564800000 } from "../../src/infrastructure/database/migrations/1795564800000-BulkRecovery";
import { BULK_QUEUE } from "../../src/infrastructure/queue/queue.constants";

async function waitUntil(
  check: () => Promise<boolean>,
  ms = 20000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for recovery condition");
}
describe("worker crash and Redis recovery", () => {
  let postgres: StartedPostgreSqlContainer,
    redis: StartedTestContainer,
    app: INestApplication,
    db: DataSource,
    worker: ChildProcess | undefined;
  let ws: string, source: string, target: string;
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
      WORKER_DB_POOL_SIZE: "4",
      REDIS_HOST: redis.getHost(),
      REDIS_PORT: String(redis.getMappedPort(6379)),
      BULK_PROCESSING_ENABLED: "true",
      BULK_CHUNK_SIZE: "2",
      BULK_WORKER_CONCURRENCY: "1",
      OUTBOX_POLL_INTERVAL_MS: "50",
      BULK_LEASE_MS: "2000",
      BULK_RECOVERY_INTERVAL_MS: "100",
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
      await new BulkTransitions1795478400000().up(runner);
      await new BulkRecovery1795564800000().up(runner);
      await new BulkIsolation1795651200000().up(runner);
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
    ws = (
      (await db.query(
        "INSERT INTO workspaces(name) VALUES ('recovery') RETURNING id",
      )) as { id: string }[]
    )[0].id;
    const stages = (await db.query(
      "INSERT INTO stages(workspace_id,name,position) VALUES ($1,'source',0),($1,'target',1) RETURNING id",
      [ws],
    )) as { id: string }[];
    source = stages[0].id;
    target = stages[1].id;
  });
  async function stopWorker(): Promise<void> {
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      const stopped = once(worker, "exit");
      worker.kill("SIGKILL");
      await stopped;
    }
    worker = undefined;
  }
  function startWorker(): void {
    worker = spawn(process.execPath, ["dist/worker.js"], {
      cwd: process.cwd(),
      env: process.env,
      stdio: "ignore",
    });
  }
  afterAll(async () => {
    await stopWorker();
    if (app) await app.close();
    if (redis) await redis.stop();
    if (postgres) await postgres.stop();
    process.env = originalEnv;
  });
  async function submit(owner: string, key: string) {
    const res = await request(app.getHttpServer())
      .post(`/workspaces/${ws}/bulk-stage-moves`)
      .set("X-Workspace-Id", ws)
      .set("Idempotency-Key", key)
      .send({ destinationStageId: target, filters: { ownerId: owner } })
      .expect(202);
    return res.body as {
      jobId: string;
      totalItems: number;
      progressUrl: string;
    };
  }
  function progress(jobId: string) {
    return request(app.getHttpServer())
      .get(`/workspaces/${ws}/bulk-stage-moves/${jobId}`)
      .set("X-Workspace-Id", ws);
  }
  it("kills a worker after committed chunks while another chunk is uncommitted, then resumes exactly once", async () => {
    await db.query(
      `INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) SELECT $1,$2,CASE WHEN g=3 THEN 'pause-inside' ELSE 'item-'||g END,'crash-owner','open',1 FROM generate_series(1,6) g`,
      [ws, source],
    );
    const job = await submit("crash-owner", "crash-key");
    expect(job.totalItems).toBe(6);
    expect(job.progressUrl).toBe(
      `/workspaces/${ws}/bulk-stage-moves/${job.jobId}`,
    );
    await request(app.getHttpServer())
      .get(job.progressUrl)
      .set("X-Workspace-Id", ws)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          status: "queued",
          totalItems: 6,
          applied: 0,
          pending: 6,
          percentage: 0,
        });
      });
    await db.query(
      `CREATE FUNCTION test_pause_chunk() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.name='pause-inside' THEN PERFORM pg_sleep(30); END IF; RETURN NEW; END $$`,
    );
    await db.query(
      `CREATE TRIGGER test_pause_chunk BEFORE UPDATE OF stage_id ON opportunities FOR EACH ROW EXECUTE FUNCTION test_pause_chunk()`,
    );
    await db.query(
      "UPDATE bulk_jobs SET next_recovery_at=now() WHERE workspace_id=$1 AND id=$2",
      [ws, job.jobId],
    );
    startWorker();
    await waitUntil(async () => {
      const rows = (await db.query(
        "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='PgSleep') AS waiting",
      )) as { waiting: boolean }[];
      return rows[0].waiting;
    });
    const during = await progress(job.jobId).expect(200);
    expect(during.body).toMatchObject({
      status: "running",
      totalItems: 6,
      applied: 2,
      pending: 4,
    });
    expect(during.body.percentage).toBeCloseTo(33.33);
    expect(during.body.lease.owner).toBeTruthy();
    const firstGeneration = during.body.lease.generation as string;
    await stopWorker();
    await waitUntil(async () => {
      const rows = (await db.query(
        "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='PgSleep') AS waiting",
      )) as { waiting: boolean }[];
      return !rows[0].waiting;
    });
    const partial = await progress(job.jobId).expect(200);
    expect(partial.body).toMatchObject({ applied: 2, pending: 4 });
    const versions = await db.query(
      "SELECT version FROM opportunities WHERE workspace_id=$1 AND owner_id='crash-owner' ORDER BY id",
      [ws],
    );
    expect(versions).toEqual([
      { version: "2" },
      { version: "2" },
      { version: "1" },
      { version: "1" },
      { version: "1" },
      { version: "1" },
    ]);
    await db.query("DROP TRIGGER test_pause_chunk ON opportunities");
    startWorker();
    await waitUntil(
      async () => (await progress(job.jobId)).body.status === "completed",
    );
    const done = await progress(job.jobId).expect(200);
    expect(done.body).toMatchObject({
      status: "completed",
      applied: 6,
      pending: 0,
      percentage: 100,
    });
    expect(BigInt(done.body.lease.generation)).toBeGreaterThan(
      BigInt(firstGeneration),
    );
    expect(
      await db.query(
        "SELECT version FROM opportunities WHERE workspace_id=$1 AND owner_id='crash-owner' ORDER BY id",
        [ws],
      ),
    ).toEqual(Array(6).fill({ version: "2" }));
    const transitions = await db.query(
      "SELECT count(*)::int AS n,count(DISTINCT bulk_job_item_id)::int AS unique_items FROM opportunity_transitions WHERE workspace_id=$1 AND bulk_job_item_id IN (SELECT id FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2)",
      [ws, job.jobId],
    );
    expect(transitions).toEqual([{ n: 6, unique_items: 6 }]);
    await stopWorker();
  });
  it("rediscovers a published delivery after isolated Redis loses data and restarts", async () => {
    await db.query(
      "INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) VALUES ($1,$2,'redis-lost','redis-owner','open',1)",
      [ws, source],
    );
    const job = await submit("redis-owner", "redis-key");
    const rows = (await db.query(
      "SELECT id FROM outbox_events WHERE workspace_id=$1 AND job_id=$2",
      [ws, job.jobId],
    )) as { id: string }[];
    const queue = new Queue(BULK_QUEUE, {
      connection: {
        host: redis.getHost(),
        port: redis.getMappedPort(6379),
        maxRetriesPerRequest: 1,
      },
    });
    await queue.add(
      "process-bulk-job",
      { workspaceId: ws, jobId: job.jobId },
      { jobId: `outbox-${rows[0].id}` },
    );
    await queue.close();
    await db.query(
      "UPDATE outbox_events SET published_at=now() WHERE workspace_id=$1 AND job_id=$2",
      [ws, job.jobId],
    );
    // Only the disposable test Redis is cleared; restart makes the loss explicit.
    const flushed = await redis.exec(["redis-cli", "FLUSHDB"]);
    expect(flushed.exitCode).toBe(0);
    // A restarted Testcontainer can receive a new host port. Close the old API
    // connection and reconnect using the freshly mapped port.
    await app.close();
    await redis.restart();
    process.env.REDIS_PORT = String(redis.getMappedPort(6379));
    const apiModule = await Test.createTestingModule({
      imports: [AppModule.forRole("api")],
    }).compile();
    app = apiModule.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    db = app.get(DataSource);
    await db.query(
      "UPDATE bulk_jobs SET next_recovery_at=now() WHERE workspace_id=$1 AND id=$2",
      [ws, job.jobId],
    );
    startWorker();
    await waitUntil(
      async () => (await progress(job.jobId)).body.status === "completed",
    );
    const recovered = await progress(job.jobId).expect(200);
    expect(recovered.body).toMatchObject({
      applied: 1,
      pending: 0,
      percentage: 100,
    });
    const events = await db.query(
      "SELECT event_type,published_at IS NOT NULL AS published FROM outbox_events WHERE workspace_id=$1 AND job_id=$2 ORDER BY id",
      [ws, job.jobId],
    );
    expect(events).toContainEqual({
      event_type: "bulk_job_recovery",
      published: true,
    });
    await stopWorker();
  });
  it("does not reschedule an active lease and rediscovers it after expiry", async () => {
    await db.query(
      "INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) VALUES ($1,$2,'lease','lease-owner','open',1)",
      [ws, source],
    );
    const job = await submit("lease-owner", "lease-key");
    await db.query(
      "UPDATE outbox_events SET published_at=now() WHERE workspace_id=$1 AND job_id=$2",
      [ws, job.jobId],
    );
    await db.query(
      "UPDATE bulk_jobs SET next_recovery_at=now() WHERE workspace_id=$1 AND id=$2",
      [ws, job.jobId],
    );
    const processing = new BulkProcessingRepository(db);
    expect(
      await processing.claimLease(ws, job.jobId, "active-owner", 5000),
    ).toBe("1");
    const recovery = new BulkRecoveryRepository();
    expect(
      await db.transaction((manager) => recovery.scheduleOne(5000, manager)),
    ).toBe(false);
    expect(
      await db.query(
        "SELECT id FROM outbox_events WHERE workspace_id=$1 AND job_id=$2",
        [ws, job.jobId],
      ),
    ).toHaveLength(1);
    await db.query(
      "UPDATE bulk_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
      [ws, job.jobId],
    );
    const expired = await progress(job.jobId).expect(200);
    expect(expired.body).toMatchObject({
      status: "running",
      pending: 1,
      lease: { owner: "active-owner", expired: true },
    });
    expect(
      await db.transaction((manager) => recovery.scheduleOne(5000, manager)),
    ).toBe(true);
    expect(
      await db.query(
        "SELECT id FROM outbox_events WHERE workspace_id=$1 AND job_id=$2 AND event_type='bulk_job_recovery'",
        [ws, job.jobId],
      ),
    ).toHaveLength(1);
  });
  it("fences a stale worker after another owner takes its expired lease", async () => {
    const opportunity = (
      (await db.query(
        "INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) VALUES ($1,$2,'fenced','fence-owner','open',1) RETURNING id",
        [ws, source],
      )) as { id: string }[]
    )[0].id;
    const job = await submit("fence-owner", "fence-key");
    const repo = new BulkProcessingRepository(db);
    const processor = new BulkProcessorService(
      db,
      repo,
      app.get(ConfigService),
    );
    const originalLock = repo.lockJob.bind(repo);
    let oldOwner = "";
    const spy = jest
      .spyOn(repo, "lockJob")
      .mockImplementationOnce(async (workspaceId, jobId, manager) => {
        // The first owner pauses before locking its chunk; a replacement takes over.
        const old = (await db.query(
          "SELECT lease_owner FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
          [ws, job.jobId],
        )) as { lease_owner: string }[];
        oldOwner = old[0].lease_owner;
        await db.query(
          "UPDATE bulk_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
          [ws, job.jobId],
        );
        expect(await repo.claimLease(ws, job.jobId, "replacement", 5000)).toBe(
          "2",
        );
        return originalLock(workspaceId, jobId, manager);
      });
    try {
      await processor.process(ws, job.jobId);
    } finally {
      spy.mockRestore();
    }
    expect(
      await db.query(
        "SELECT stage_id,version FROM opportunities WHERE workspace_id=$1 AND id=$2",
        [ws, opportunity],
      ),
    ).toEqual([{ stage_id: source, version: "1" }]);
    expect(
      await db.query(
        "SELECT status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
        [ws, job.jobId],
      ),
    ).toEqual([{ status: "pending" }]);
    await repo.failAttempt(ws, job.jobId, oldOwner, "1", true, "stale failure");
    expect(
      await db.query(
        "SELECT lease_owner,lease_generation FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
        [ws, job.jobId],
      ),
    ).toEqual([{ lease_owner: "replacement", lease_generation: "2" }]);
  });
  it("returns 404 across workspaces and exposes committed outcome counts", async () => {
    const empty = await submit("no-match", "empty-key");
    const response = await progress(empty.jobId).expect(200);
    expect(response.body).toMatchObject({
      status: "completed",
      totalItems: 0,
      applied: 0,
      pending: 0,
      percentage: 100,
    });
    const other = (
      (await db.query(
        "INSERT INTO workspaces(name) VALUES ('other') RETURNING id",
      )) as { id: string }[]
    )[0].id;
    await request(app.getHttpServer())
      .get(`/workspaces/${other}/bulk-stage-moves/${empty.jobId}`)
      .set("X-Workspace-Id", other)
      .expect(404);
  });
});
