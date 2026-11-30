import "reflect-metadata";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import { DataSource } from "typeorm";
import { Queue } from "bullmq";
import { spawn, ChildProcess } from "node:child_process";
import { once } from "node:events";
import { getQueueToken } from "@nestjs/bullmq";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { BULK_QUEUE } from "../../src/infrastructure/queue/queue.constants";
import { OpportunityFoundation1795132800000 } from "../../src/infrastructure/database/migrations/1795132800000-OpportunityFoundation";
import { BigintIdentities1795219200000 } from "../../src/infrastructure/database/migrations/1795219200000-BigintIdentities";
import { BulkSubmission1795392000000 } from "../../src/infrastructure/database/migrations/1795392000000-BulkSubmission";
import { BulkTransitions1795478400000 } from "../../src/infrastructure/database/migrations/1795478400000-BulkTransitions";
import { BulkRecovery1795564800000 } from "../../src/infrastructure/database/migrations/1795564800000-BulkRecovery";
import { BulkIsolation1795651200000 } from "../../src/infrastructure/database/migrations/1795651200000-BulkIsolation";
import { BulkProcessingRepository } from "../../src/modules/bulk-jobs/repositories/bulk-processing.repository";
import { BulkProcessorService } from "../../src/modules/bulk-jobs/processors/bulk-processor.service";

const waitUntil = async (check: () => Promise<boolean>, ms = 12000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("timed out waiting for worker");
};
type Fixture = { ws: string; source: string; target: string; manual: string };
describe("bulk isolation and concurrency", () => {
  let postgres: StartedPostgreSqlContainer,
    redis: StartedTestContainer,
    app: INestApplication,
    worker: TestingModule,
    db: DataSource,
    repo: BulkProcessingRepository,
    processor: BulkProcessorService,
    queue: Queue;
  let one: Fixture, two: Fixture, three: Fixture;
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
      API_DB_POOL_SIZE: "5",
      WORKER_DB_POOL_SIZE: "5",
      REDIS_HOST: redis.getHost(),
      REDIS_PORT: String(redis.getMappedPort(6379)),
      BULK_PROCESSING_ENABLED: "true",
      BULK_CHUNK_SIZE: "2",
      BULK_WORKER_CONCURRENCY: "1",
      OUTBOX_POLL_INTERVAL_MS: "50",
      BULK_LEASE_MS: "5000",
      BULK_RECOVERY_INTERVAL_MS: "30000",
      BULK_CHUNK_PACE_MS: "100",
      BULK_RESOURCE_RETRY_MS: "50",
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
    } catch (e) {
      await runner.rollbackTransaction();
      throw e;
    } finally {
      await runner.release();
    }
    const createWorkspace = async (name: string): Promise<Fixture> => {
      const ws = (
        (await db.query(
          "INSERT INTO workspaces(name) VALUES ($1) RETURNING id",
          [name],
        )) as { id: string }[]
      )[0].id;
      const stages = (await db.query(
        "INSERT INTO stages(workspace_id,name,position) VALUES ($1,'source',0),($1,'target',1),($1,'manual',2) RETURNING id",
        [ws],
      )) as { id: string }[];
      return {
        ws,
        source: stages[0].id,
        target: stages[1].id,
        manual: stages[2].id,
      };
    };
    one = await createWorkspace("one");
    two = await createWorkspace("two");
    three = await createWorkspace("three");
    // The worker module is compiled but not initialized until the scheduling test.
    worker = await Test.createTestingModule({
      imports: [AppModule.forRole("worker")],
    }).compile();
    repo = worker.get(BulkProcessingRepository);
    processor = worker.get(BulkProcessorService);
    queue = worker.get<Queue>(getQueueToken(BULK_QUEUE));
    await queue.waitUntilReady();
  });
  afterAll(async () => {
    if (worker) await worker.close();
    if (app) await app.close();
    if (redis) await redis.stop();
    if (postgres) await postgres.stop();
    process.env = originalEnv;
  });
  const opp = async (f: Fixture, owner: string) =>
    (
      (await db.query(
        "INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) VALUES ($1,$2,'deal',$3,'open',1) RETURNING id",
        [f.ws, f.source, owner],
      )) as { id: string }[]
    )[0].id;
  const submit = async (f: Fixture, owner: string, key: string) => {
    const res = await request(app.getHttpServer())
      .post(`/workspaces/${f.ws}/bulk-stage-moves`)
      .set("X-Workspace-Id", f.ws)
      .set("Idempotency-Key", key)
      .send({ destinationStageId: f.target, filters: { ownerId: owner } })
      .expect(202);
    return res.body.jobId as string;
  };
  const move = (f: Fixture, id: string) =>
    request(app.getHttpServer())
      .patch(`/workspaces/${f.ws}/opportunities/${id}/stage`)
      .set("X-Workspace-Id", f.ws)
      .send({ stageId: f.manual });
  it("enforces one active job per workspace and the global cap across concurrent admissions", async () => {
    await opp(one, "gate-a");
    await opp(one, "gate-b");
    await opp(two, "gate-c");
    await opp(three, "gate-d");
    const a = await submit(one, "gate-a", "gate-a"),
      b = await submit(one, "gate-b", "gate-b"),
      c = await submit(two, "gate-c", "gate-c"),
      d = await submit(three, "gate-d", "gate-d");
    const [first, second] = await Promise.all([
      repo.claimLease(one.ws, a, "owner-a", 30000),
      repo.claimLease(one.ws, b, "owner-b", 30000),
    ]);
    expect([first, second].filter((x) => x === "1")).toHaveLength(1);
    expect([first, second].filter((x) => x === "busy")).toHaveLength(1);
    // A second repository uses the API pool, proving the cap is shared across connections/processes.
    const otherPool = new BulkProcessingRepository(db);
    expect(await otherPool.claimLease(two.ws, c, "owner-c", 30000)).toBe("1");
    expect(await otherPool.claimLease(three.ws, d, "owner-d", 30000)).toBe(
      "busy",
    );
    const active = await db.query(
      "SELECT workspace_id,count(*)::int AS n FROM bulk_jobs WHERE lease_owner IS NOT NULL GROUP BY workspace_id ORDER BY workspace_id",
    );
    expect(active).toEqual([
      { workspace_id: one.ws, n: 1 },
      { workspace_id: two.ws, n: 1 },
    ]);
    // The partial unique index also rejects a writer that bypasses the admission code.
    const unclaimed = first === "busy" ? a : b;
    await expect(
      db.query(
        "UPDATE bulk_jobs SET lease_owner='bypass',lease_expires_at=now()+interval '1 minute' WHERE workspace_id=$1 AND id=$2",
        [one.ws, unclaimed],
      ),
    ).rejects.toThrow();
    const acquired =
      first === "1" ? { id: a, owner: "owner-a" } : { id: b, owner: "owner-b" };
    await repo.failAttempt(
      one.ws,
      acquired.id,
      acquired.owner,
      "1",
      true,
      "fixture complete",
    );
    await repo.failAttempt(two.ws, c, "owner-c", "1", true, "fixture complete");
    await db.query(
      "UPDATE bulk_jobs SET status='failed',completed_at=now() WHERE id=ANY($1::bigint[])",
      [[a, b, c, d]],
    );
  });
  it("does not free capacity for an expired lease while its transaction holds the job lock", async () => {
    await opp(one, "stale-one");
    await opp(two, "stale-two");
    await opp(three, "stale-three");
    const a = await submit(one, "stale-one", "stale-one"),
      b = await submit(two, "stale-two", "stale-two"),
      c = await submit(three, "stale-three", "stale-three");
    expect(await repo.claimLease(one.ws, a, "stale-a", 30000)).toBe("1");
    expect(await repo.claimLease(two.ws, b, "stale-b", 30000)).toBe("1");
    await db.query(
      "UPDATE bulk_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
      [one.ws, a],
    );
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await runner.query(
        "SELECT id FROM bulk_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
        [one.ws, a],
      );
      expect(await repo.claimLease(three.ws, c, "new-c", 30000)).toBe("busy");
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
    expect(await repo.claimLease(three.ws, c, "new-c", 30000)).toBe("1");
    const stale = await db.query(
      "SELECT status,lease_owner FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
      [one.ws, a],
    );
    expect(stale).toEqual([{ status: "queued", lease_owner: null }]);
    await repo.failAttempt(two.ws, b, "stale-b", "1", true, "fixture complete");
    await repo.failAttempt(three.ws, c, "new-c", "1", true, "fixture complete");
    await db.query(
      "UPDATE bulk_jobs SET status='failed',completed_at=now() WHERE id=ANY($1::bigint[])",
      [[a, b, c]],
    );
  });
  it("preserves a manual move that commits before the bulk update", async () => {
    const id = await opp(one, "manual-first"),
      job = await submit(one, "manual-first", "manual-first");
    await move(one, id).expect(200);
    await processor.process(one.ws, job);
    expect(
      await db.query(
        "SELECT stage_id,version FROM opportunities WHERE workspace_id=$1 AND id=$2",
        [one.ws, id],
      ),
    ).toEqual([{ stage_id: one.manual, version: "2" }]);
    expect(
      await db.query(
        "SELECT status FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2",
        [one.ws, job],
      ),
    ).toEqual([{ status: "skipped_conflict" }]);
    expect(
      await db.query(
        "SELECT from_stage_id,to_stage_id,bulk_job_item_id FROM opportunity_transitions WHERE workspace_id=$1 AND opportunity_id=$2",
        [one.ws, id],
      ),
    ).toEqual([
      {
        from_stage_id: one.source,
        to_stage_id: one.manual,
        bulk_job_item_id: null,
      },
    ]);
  });
  it("serializes simultaneous edits and keeps interactive requests responsive across workspaces", async () => {
    const id = await opp(one, "bulk-first"),
      job = await submit(one, "bulk-first", "bulk-first");
    let announce!: () => void, release!: () => void;
    const locked = new Promise<void>((r) => {
      announce = r;
    });
    const resume = new Promise<void>((r) => {
      release = r;
    });
    const original = repo.lockPending.bind(repo);
    const spy = jest
      .spyOn(repo, "lockPending")
      .mockImplementationOnce(async (...args) => {
        const items = await original(...args);
        announce();
        await resume;
        return items;
      });
    const processing = processor.process(one.ws, job);
    await locked;
    const manual = move(one, id)
      .expect(200)
      .then((r) => r);
    try {
      const [same, other] = await Promise.all([
        request(app.getHttpServer())
          .get(`/workspaces/${one.ws}/opportunities`)
          .set("X-Workspace-Id", one.ws)
          .query({ stageId: one.source })
          .timeout({ deadline: 3000 })
          .expect(200),
        request(app.getHttpServer())
          .get(`/workspaces/${two.ws}/opportunities`)
          .set("X-Workspace-Id", two.ws)
          .query({ stageId: two.source })
          .timeout({ deadline: 3000 })
          .expect(200),
      ]);
      expect(same.body.items.some((x: { id: string }) => x.id === id)).toBe(
        true,
      );
      expect(Array.isArray(other.body.items)).toBe(true);
      const waiting = await Promise.race([
        manual.then(() => false),
        new Promise<boolean>((r) => setTimeout(() => r(true), 100)),
      ]);
      expect(waiting).toBe(true);
    } finally {
      release();
      spy.mockRestore();
    }
    await processing;
    await manual;
    expect(
      await db.query(
        "SELECT stage_id,version FROM opportunities WHERE workspace_id=$1 AND id=$2",
        [one.ws, id],
      ),
    ).toEqual([{ stage_id: one.manual, version: "3" }]);
    const transitions = await db.query(
      "SELECT from_stage_id,to_stage_id,bulk_job_item_id FROM opportunity_transitions WHERE workspace_id=$1 AND opportunity_id=$2 ORDER BY id",
      [one.ws, id],
    );
    expect(transitions).toHaveLength(2);
    expect(transitions[0]).toMatchObject({
      from_stage_id: one.source,
      to_stage_id: one.target,
    });
    expect(transitions[0].bulk_job_item_id).not.toBeNull();
    expect(transitions[1]).toEqual({
      from_stage_id: one.target,
      to_stage_id: one.manual,
      bulk_job_item_id: null,
    });
  });
  it("coordinates two real worker processes without blocking a different workspace", async () => {
    const blocked = await opp(one, "process-block"),
      sameWorkspace = await opp(one, "process-same"),
      otherWorkspace = await opp(two, "process-other");
    const a = await submit(one, "process-block", "process-block"),
      b = await submit(one, "process-same", "process-same"),
      c = await submit(two, "process-other", "process-other");
    await db.query(
      `CREATE FUNCTION test_tenant_gate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.owner_id='process-block' THEN PERFORM pg_advisory_xact_lock(876532,9); END IF; RETURN NEW; END $$`,
    );
    await db.query(
      "CREATE TRIGGER test_tenant_gate BEFORE UPDATE OF stage_id ON opportunities FOR EACH ROW EXECUTE FUNCTION test_tenant_gate()",
    );
    await queue.add(
      "process-bulk-job",
      { workspaceId: one.ws, jobId: a },
      { jobId: "process-block", attempts: 5 },
    );
    await db.query(
      "UPDATE outbox_events SET published_at=now() WHERE (workspace_id=$1 AND job_id=ANY($2::bigint[])) OR (workspace_id=$3 AND job_id=$4)",
      [one.ws, [a, b], two.ws, c],
    );
    const gate = db.createQueryRunner();
    await gate.connect();
    await gate.query("SELECT pg_advisory_lock(876532,9)");
    const children: ChildProcess[] = [];
    try {
      for (let i = 0; i < 2; i++)
        children.push(
          spawn(process.execPath, ["dist/worker.js"], {
            cwd: process.cwd(),
            env: process.env,
            stdio: "ignore",
          }),
        );
      await waitUntil(
        async () =>
          (
            await db.query(
              "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory') AS waiting",
            )
          )[0].waiting,
      );
      // Enqueue competitors only after the first job holds the workspace lease.
      await queue.add(
        "process-bulk-job",
        { workspaceId: one.ws, jobId: b },
        { jobId: "process-same", attempts: 5 },
      );
      await queue.add(
        "process-bulk-job",
        { workspaceId: two.ws, jobId: c },
        { jobId: "process-other", attempts: 5 },
      );
      // The blocked workspace holds one lease. Another process must finish another workspace's job.
      await waitUntil(
        async () =>
          (
            await db.query(
              "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
              [two.ws, c],
            )
          )[0].status === "completed",
        4000,
      );
      const same = await db.query(
        "SELECT status,lease_owner FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
        [one.ws, b],
      );
      expect(same[0].lease_owner).toBeNull();
      const active = await db.query(
        "SELECT count(*)::int AS n FROM bulk_jobs WHERE workspace_id=$1 AND lease_owner IS NOT NULL",
        [one.ws],
      );
      expect(active).toEqual([{ n: 1 }]);
      expect(
        await db.query(
          "SELECT stage_id FROM opportunities WHERE workspace_id=$1 AND id=ANY($2::bigint[]) ORDER BY id",
          [one.ws, [blocked, sameWorkspace]],
        ),
      ).toEqual([{ stage_id: one.source }, { stage_id: one.source }]);
      expect(
        await db.query(
          "SELECT stage_id FROM opportunities WHERE workspace_id=$1 AND id=$2",
          [two.ws, otherWorkspace],
        ),
      ).toEqual([{ stage_id: two.target }]);
      await gate.query("SELECT pg_advisory_unlock(876532,9)");
      await waitUntil(
        async () =>
          (
            await db.query(
              "SELECT count(*)::int AS n FROM bulk_jobs WHERE workspace_id=$1 AND id=ANY($2::bigint[]) AND status='completed'",
              [one.ws, [a, b]],
            )
          )[0].n === 2,
      );
    } finally {
      await gate.query("SELECT pg_advisory_unlock_all()");
      await gate.release();
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill("SIGKILL");
          await exited;
        }
      }
      await db.query("DROP TRIGGER test_tenant_gate ON opportunities");
      await db.query("DROP FUNCTION test_tenant_gate()");
    }
  });
  it("yields between chunks so a different workspace progresses with one worker", async () => {
    await db.query(
      "INSERT INTO opportunities(workspace_id,stage_id,name,owner_id,status,value_minor) SELECT $1,$2,'long-'||g,'fair-long','open',1 FROM generate_series(1,30) g",
      [one.ws, one.source],
    );
    await opp(two, "fair-short");
    const long = await submit(one, "fair-long", "fair-long"),
      short = await submit(two, "fair-short", "fair-short");
    await queue.add(
      "process-bulk-job",
      { workspaceId: one.ws, jobId: long },
      { jobId: "fair-long", attempts: 5 },
    );
    await queue.add(
      "process-bulk-job",
      { workspaceId: two.ws, jobId: short },
      { jobId: "fair-short", attempts: 5 },
    );
    // Prevent the publisher from creating additional deliveries for this deterministic queue order.
    await db.query(
      "UPDATE outbox_events SET published_at=now() WHERE (workspace_id=$1 AND job_id=$2) OR (workspace_id=$3 AND job_id=$4)",
      [one.ws, long, two.ws, short],
    );
    await worker.init();
    await waitUntil(
      async () =>
        (
          await db.query(
            "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
            [two.ws, short],
          )
        )[0].status === "completed",
    );
    const remaining = await db.query(
      "SELECT count(*)::int AS n FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2 AND status='pending'",
      [one.ws, long],
    );
    expect(remaining[0].n).toBeGreaterThan(0);
    await waitUntil(
      async () =>
        (
          await db.query(
            "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
            [one.ws, long],
          )
        )[0].status === "completed",
    );
    expect(
      await db.query(
        "SELECT count(*)::int AS n FROM opportunity_transitions WHERE workspace_id=$1 AND bulk_job_item_id IN (SELECT id FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2)",
        [one.ws, long],
      ),
    ).toEqual([{ n: 30 }]);
  });
});
