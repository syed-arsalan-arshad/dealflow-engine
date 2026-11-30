import { BulkIsolation1795651200000 } from "../../src/infrastructure/database/migrations/1795651200000-BulkIsolation";
import { BulkRecovery1795564800000 } from "../../src/infrastructure/database/migrations/1795564800000-BulkRecovery";
import "reflect-metadata";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import { getQueueToken } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { DataSource } from "typeorm";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { OpportunityFoundation1795132800000 } from "../../src/infrastructure/database/migrations/1795132800000-OpportunityFoundation";
import { BigintIdentities1795219200000 } from "../../src/infrastructure/database/migrations/1795219200000-BigintIdentities";
import { BulkSubmission1795392000000 } from "../../src/infrastructure/database/migrations/1795392000000-BulkSubmission";
import { BulkTransitions1795478400000 } from "../../src/infrastructure/database/migrations/1795478400000-BulkTransitions";
import { BULK_QUEUE } from "../../src/infrastructure/queue/queue.constants";
import { BulkProcessorService } from "../../src/modules/bulk-jobs/processors/bulk-processor.service";
import { BulkProcessingRepository } from "../../src/modules/bulk-jobs/repositories/bulk-processing.repository";
import { OutboxPublisherRepository } from "../../src/infrastructure/outbox/outbox-publisher.repository";
import { OutboxPublisherService } from "../../src/modules/bulk-jobs/publishers/outbox-publisher.service";

const waitUntil = async (check: () => Promise<boolean>, timeoutMs = 12000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for worker state");
};
describe("bulk worker and outbox", () => {
  let postgres: StartedPostgreSqlContainer,
    redis: StartedTestContainer,
    app: INestApplication,
    workerModule: TestingModule,
    db: DataSource,
    queue: Queue;
  let ws: string,
    source: string,
    target: string,
    rollbackJob: string,
    rollbackOpportunity: string,
    outboxId: string;
  const originalEnv = { ...process.env };
  beforeAll(async () => {
    postgres = await new PostgreSqlContainer("postgres:17-alpine").start();
    redis = await new GenericContainer("redis:8-alpine")
      .withExposedPorts(6379)
      .withCommand(["redis-server", "--requirepass", "test-redis-password"])
      .start();
    Object.assign(process.env, {
      NODE_ENV: "test",
      PORT: "3000",
      DATABASE_HOST: postgres.getHost(),
      DATABASE_PORT: String(postgres.getPort()),
      DATABASE_NAME: postgres.getDatabase(),
      DATABASE_USER: postgres.getUsername(),
      DATABASE_PASSWORD: postgres.getPassword(),
      API_DB_POOL_SIZE: "5",
      WORKER_DB_POOL_SIZE: "5",
      REDIS_HOST: redis.getHost(),
      REDIS_PORT: String(redis.getMappedPort(6379)),
      REDIS_USERNAME: "default",
      REDIS_PASSWORD: "test-redis-password",
      BULK_PROCESSING_ENABLED: "true",
      BULK_CHUNK_SIZE: "2",
      BULK_WORKER_CONCURRENCY: "2",
      OUTBOX_POLL_INTERVAL_MS: "50",
    });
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
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await new OpportunityFoundation1795132800000().up(runner);
      await new BigintIdentities1795219200000().up(runner);
      await new BulkSubmission1795392000000().up(runner);
      await new BulkRecovery1795564800000().up(runner);
      await new BulkIsolation1795651200000().up(runner);
      await new BulkTransitions1795478400000().up(runner);
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
    const w = (await db.query(
      "INSERT INTO workspaces(name) VALUES ('worker-test') RETURNING id",
    )) as { id: string }[];
    ws = w[0].id;
    const s = (await db.query(
      "INSERT INTO stages(workspace_id,name,position) VALUES ($1,'source',0),($1,'target',1) RETURNING id",
      [ws],
    )) as { id: string }[];
    source = s[0].id;
    target = s[1].id;
    // Compile without init: direct processor tests run before starting the polling runtime.
    workerModule = await Test.createTestingModule({
      imports: [AppModule.forRole("worker")],
    }).compile();
    queue = workerModule.get<Queue>(getQueueToken(BULK_QUEUE));
    await queue.waitUntilReady();
  });
  afterAll(async () => {
    if (workerModule) await workerModule.close();
    if (app) await app.close();
    if (redis) await redis.stop();
    if (postgres) await postgres.stop();
    process.env = originalEnv;
  });
  const createOpp = async (owner: string, stage: string) =>
    (
      (await db.query(
        "INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) VALUES ($1,$2,'worker item',$3,'open',100) RETURNING id",
        [ws, stage, owner],
      )) as { id: string }[]
    )[0].id;
  const submit = async (owner: string, key: string) =>
    (
      await request(app.getHttpServer())
        .post(`/workspaces/${ws}/bulk-stage-moves`)
        .set("X-Workspace-Id", ws)
        .set("Idempotency-Key", key)
        .send({ destinationStageId: target, filters: { ownerId: owner } })
        .expect(202)
    ).body as { jobId: string; totalItems: number };
  it("rolls back opportunity, history and item together when history insertion fails", async () => {
    rollbackOpportunity = await createOpp("rollback", source);
    const result = await submit("rollback", "rollback-key");
    rollbackJob = result.jobId;
    const repo = workerModule.get(BulkProcessingRepository);
    const spy = jest
      .spyOn(repo, "recordTransitions")
      .mockRejectedValueOnce(new Error("injected transition failure"));
    try {
      await expect(
        workerModule.get(BulkProcessorService).process(ws, rollbackJob),
      ).rejects.toThrow("injected transition failure");
    } finally {
      spy.mockRestore();
    }
    expect(
      await db.query(
        "SELECT stage_id,version FROM opportunities WHERE workspace_id=$1 AND id=$2",
        [ws, rollbackOpportunity],
      ),
    ).toEqual([{ stage_id: source, version: "1" }]);
    expect(
      await db.query(
        "SELECT status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
        [ws, rollbackJob],
      ),
    ).toEqual([{ status: "pending" }]);
    expect(
      await db.query(
        "SELECT id FROM opportunity_transitions WHERE workspace_id=$1 AND opportunity_id=$2",
        [ws, rollbackOpportunity],
      ),
    ).toHaveLength(0);
    await workerModule.get(BulkProcessorService).process(ws, rollbackJob);
    expect(
      await db.query(
        "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
        [ws, rollbackJob],
      ),
    ).toEqual([{ status: "completed" }]);
  });
  it("retries failed publishing and tolerates a crash after publishing before marking", async () => {
    const outbox = workerModule.get(OutboxPublisherRepository),
      publisher = workerModule.get(OutboxPublisherService);
    const events = (await db.query(
      "SELECT id FROM outbox_events WHERE workspace_id=$1 AND job_id=$2",
      [ws, rollbackJob],
    )) as { id: string }[];
    outboxId = events[0].id;
    const sendSpy = jest
      .spyOn(queue, "add")
      .mockRejectedValueOnce(new Error("redis unavailable"));
    try {
      await expect(publisher.publishOne()).resolves.toBe(true);
    } finally {
      sendSpy.mockRestore();
    }
    const failed = await db.query(
      "SELECT attempts,published_at FROM outbox_events WHERE id=$1",
      [outboxId],
    );
    expect(failed).toEqual([{ attempts: 1, published_at: null }]);
    await db.query(
      "UPDATE outbox_events SET next_attempt_at=now() WHERE id=$1",
      [outboxId],
    );
    const markSpy = jest
      .spyOn(outbox, "published")
      .mockRejectedValueOnce(new Error("crash after send"));
    try {
      await expect(publisher.publishOne()).rejects.toThrow("crash after send");
    } finally {
      markSpy.mockRestore();
    }
    expect(
      (
        await db.query("SELECT published_at FROM outbox_events WHERE id=$1", [
          outboxId,
        ])
      )[0].published_at,
    ).toBeNull();
    expect(await queue.getJob(`outbox-${outboxId}`)).toBeDefined();
    await expect(publisher.publishOne()).resolves.toBe(true);
    expect(
      (
        await db.query("SELECT published_at FROM outbox_events WHERE id=$1", [
          outboxId,
        ])
      )[0].published_at,
    ).not.toBeNull();
    expect(await queue.getJobCounts("waiting")).toMatchObject({ waiting: 1 });
  });
  it("publishes and processes chunks, conflicts and no-ops without duplicate transitions", async () => {
    const appliedA = await createOpp("flow", source),
      appliedB = await createOpp("flow", source),
      noop = await createOpp("flow", target),
      conflict = await createOpp("flow", source);
    const job = await submit("flow", "flow-key");
    expect(job.totalItems).toBe(4);
    await db.query(
      "UPDATE opportunities SET stage_id=$3,version=version+1 WHERE workspace_id=$1 AND id=$2",
      [ws, conflict, target],
    );
    await queue.add(
      "process-bulk-job",
      { workspaceId: ws, jobId: job.jobId },
      { jobId: "duplicate-delivery", attempts: 2 },
    );
    await workerModule.init();
    await waitUntil(async () => {
      const rows = (await db.query(
        "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
        [ws, job.jobId],
      )) as { status: string }[];
      return rows[0].status === "completed";
    });
    const items = await db.query(
      "SELECT opportunity_id,status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2 ORDER BY opportunity_id",
      [ws, job.jobId],
    );
    expect(items).toEqual([
      { opportunity_id: appliedA, status: "applied" },
      { opportunity_id: appliedB, status: "applied" },
      { opportunity_id: noop, status: "skipped_noop" },
      { opportunity_id: conflict, status: "skipped_conflict" },
    ]);
    const moved = await db.query(
      "SELECT id,stage_id,version FROM opportunities WHERE workspace_id=$1 AND id=ANY($2::bigint[]) ORDER BY id",
      [ws, [appliedA, appliedB, noop, conflict]],
    );
    expect(moved).toEqual([
      { id: appliedA, stage_id: target, version: "2" },
      { id: appliedB, stage_id: target, version: "2" },
      { id: noop, stage_id: target, version: "1" },
      { id: conflict, stage_id: target, version: "2" },
    ]);
    const history = await db.query(
      "SELECT opportunity_id,bulk_job_item_id FROM opportunity_transitions WHERE workspace_id=$1 AND opportunity_id=ANY($2::bigint[]) ORDER BY opportunity_id",
      [ws, [appliedA, appliedB, noop, conflict]],
    );
    const progress = await request(app.getHttpServer())
      .get(`/workspaces/${ws}/bulk-stage-moves/${job.jobId}`)
      .set("X-Workspace-Id", ws)
      .expect(200);
    expect(progress.body).toMatchObject({
      totalItems: 4,
      applied: 2,
      skippedNoop: 1,
      skippedConflict: 1,
      failed: 0,
      pending: 0,
      percentage: 100,
    });
    expect(history).toHaveLength(2);
    expect(
      history.map((row: { opportunity_id: string }) => row.opportunity_id),
    ).toEqual([appliedA, appliedB]);
    await waitUntil(
      async () =>
        (
          await db.query(
            "SELECT published_at FROM outbox_events WHERE workspace_id=$1 AND job_id=$2",
            [ws, job.jobId],
          )
        )[0].published_at !== null,
    );
    await waitUntil(
      async () =>
        (await queue.getJob("duplicate-delivery"))
          ?.getState()
          .then((state) => state === "completed") ?? false,
    );
    expect(
      await db.query(
        "SELECT id FROM opportunity_transitions WHERE workspace_id=$1 AND opportunity_id=$2",
        [ws, rollbackOpportunity],
      ),
    ).toHaveLength(1);
  });
  it("retries a transient worker failure and applies the item once", async () => {
    const opportunity = await createOpp("retry-test", source);
    const rows = (await db.query(
      "INSERT INTO bulk_jobs(workspace_id,destination_stage_id,filters,status,total_items) VALUES ($1,$2,'{}','queued',1) RETURNING id",
      [ws, target],
    )) as { id: string }[];
    const jobId = rows[0].id;
    await db.query(
      "INSERT INTO bulk_job_items(workspace_id,job_id,opportunity_id,expected_version) VALUES ($1,$2,$3,1)",
      [ws, jobId, opportunity],
    );
    const spy = jest
      .spyOn(workerModule.get(BulkProcessingRepository), "lockPending")
      .mockRejectedValueOnce(new Error("temporary failure"));
    try {
      await queue.add(
        "process-bulk-job",
        { workspaceId: ws, jobId },
        {
          jobId: "retry-test",
          attempts: 2,
          backoff: { type: "fixed", delay: 50 },
        },
      );
      await waitUntil(
        async () =>
          (
            await db.query(
              "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
              [ws, jobId],
            )
          )[0].status === "completed",
      );
    } finally {
      spy.mockRestore();
    }
    expect(
      await db.query(
        "SELECT status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
        [ws, jobId],
      ),
    ).toEqual([{ status: "applied" }]);
    expect(
      await db.query(
        "SELECT id FROM opportunity_transitions WHERE workspace_id=$1 AND opportunity_id=$2",
        [ws, opportunity],
      ),
    ).toHaveLength(1);
  });
  it("marks a job failed after its queue delivery exhausts retries without hiding pending items", async () => {
    const opportunity = await createOpp("fatal-test", source);
    const rows = (await db.query(
      "INSERT INTO bulk_jobs(workspace_id,destination_stage_id,filters,status,total_items) VALUES ($1,$2,'{}','queued',1) RETURNING id",
      [ws, target],
    )) as { id: string }[];
    const jobId = rows[0].id;
    await db.query(
      "INSERT INTO bulk_job_items(workspace_id,job_id,opportunity_id,expected_version) VALUES ($1,$2,$3,1)",
      [ws, jobId, opportunity],
    );
    const spy = jest
      .spyOn(workerModule.get(BulkProcessingRepository), "lockPending")
      .mockRejectedValueOnce(new Error("injected permanent failure"));
    try {
      await queue.add(
        "process-bulk-job",
        { workspaceId: ws, jobId },
        { jobId: "failure-test", attempts: 1 },
      );
      await waitUntil(
        async () =>
          (
            await db.query(
              "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
              [ws, jobId],
            )
          )[0].status === "failed",
      );
    } finally {
      spy.mockRestore();
    }
    expect(
      await db.query(
        "SELECT status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
        [ws, jobId],
      ),
    ).toEqual([{ status: "pending" }]);
    const failedProgress = await request(app.getHttpServer())
      .get(`/workspaces/${ws}/bulk-stage-moves/${jobId}`)
      .set("X-Workspace-Id", ws)
      .expect(200);
    expect(failedProgress.body).toMatchObject({
      status: "failed",
      pending: 1,
      percentage: 0,
    });
    expect(
      await db.query(
        "SELECT stage_id,version FROM opportunities WHERE workspace_id=$1 AND id=$2",
        [ws, opportunity],
      ),
    ).toEqual([{ stage_id: source, version: "1" }]);
  });
});
