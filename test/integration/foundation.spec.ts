import { BulkIsolation1795651200000 } from "../../src/infrastructure/database/migrations/1795651200000-BulkIsolation";
import { BulkRecovery1795564800000 } from "../../src/infrastructure/database/migrations/1795564800000-BulkRecovery";
import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import request from "supertest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AppModule } from "../../src/app.module";
import { DataSource } from "typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { BULK_QUEUE } from "../../src/infrastructure/queue/queue.constants";
import { RedisHealthService } from "../../src/infrastructure/queue/redis-health.service";
import { BulkTransitions1795478400000 } from "../../src/infrastructure/database/migrations/1795478400000-BulkTransitions";
import { BulkSubmission1795392000000 } from "../../src/infrastructure/database/migrations/1795392000000-BulkSubmission";
import { Foundation1795046400000 } from "../../src/infrastructure/database/migrations/1795046400000-Foundation";
import { OpportunityFoundation1795132800000 } from "../../src/infrastructure/database/migrations/1795132800000-OpportunityFoundation";
import { BigintIdentities1795219200000 } from "../../src/infrastructure/database/migrations/1795219200000-BigintIdentities";
import { MigrationLedgerIdentity1795305600000 } from "../../src/infrastructure/database/migrations/1795305600000-MigrationLedgerIdentity";

describe("foundation with PostgreSQL and Redis", () => {
  let postgres: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let app: INestApplication;
  let worker: TestingModule | undefined;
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
      API_DB_POOL_SIZE: "3",
      WORKER_DB_POOL_SIZE: "2",
      REDIS_HOST: redis.getHost(),
      REDIS_PORT: String(redis.getMappedPort(6379)),
    });
    const module = await Test.createTestingModule({
      imports: [AppModule.forRole("api")],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    if (worker) await worker.close();
    if (app) await app.close();
    if (redis) await redis.stop();
    if (postgres) await postgres.stop();
    process.env = originalEnv;
  });

  it("answers liveness and proves real PostgreSQL and Redis readiness", async () => {
    await request(app.getHttpServer())
      .get("/health/live")
      .expect(200, { status: "ok" });
    await request(app.getHttpServer()).get("/health/ready").expect(200, {
      status: "ok",
      postgres: "ok",
      redis: "ok",
    });
    const db = app.get(DataSource);
    expect(await db.query("SELECT 1 AS value")).toEqual([{ value: 1 }]);
    await expect(app.get(RedisHealthService).ping()).resolves.toBeUndefined();
    const queue = app.get<Queue>(getQueueToken(BULK_QUEUE));
    await queue.waitUntilReady();
    await expect(queue.getJobCounts("waiting")).resolves.toHaveProperty(
      "waiting",
    );
  });

  it("applies the baseline migration once", async () => {
    const db = new DataSource({
      type: "postgres",
      host: postgres.getHost(),
      port: postgres.getPort(),
      username: postgres.getUsername(),
      password: postgres.getPassword(),
      database: postgres.getDatabase(),
      migrations: [Foundation1795046400000],
    });
    await db.initialize();
    try {
      expect(await db.runMigrations()).toHaveLength(1);
      expect(await db.runMigrations()).toHaveLength(0);
    } finally {
      await db.destroy();
    }
  });

  it("runs the complete migration chain through TypeORM and records the ledger upgrade", async () => {
    const db = new DataSource({
      type: "postgres",
      host: postgres.getHost(),
      port: postgres.getPort(),
      username: postgres.getUsername(),
      password: postgres.getPassword(),
      database: postgres.getDatabase(),
      migrations: [
        Foundation1795046400000,
        OpportunityFoundation1795132800000,
        BigintIdentities1795219200000,
        MigrationLedgerIdentity1795305600000,
        BulkSubmission1795392000000,
        BulkTransitions1795478400000,
        BulkRecovery1795564800000,
        BulkIsolation1795651200000,
      ],
    });
    await db.initialize();
    try {
      expect(await db.runMigrations({ transaction: "each" })).toHaveLength(7);
      expect(await db.runMigrations({ transaction: "each" })).toHaveLength(0);
      const rows = await db.query(
        "SELECT table_name, data_type, identity_generation FROM information_schema.columns WHERE table_schema='public' AND column_name='id' ORDER BY table_name",
      );
      expect(rows).toHaveLength(10);
      for (const row of rows as {
        data_type: string;
        identity_generation: string;
      }[]) {
        expect(row.data_type).toBe("bigint");
        expect(row.identity_generation).toBe("ALWAYS");
      }
    } finally {
      await db.destroy();
    }
  });

  it("creates a worker application context with the worker pool configuration", async () => {
    worker = await Test.createTestingModule({
      imports: [AppModule.forRole("worker")],
    }).compile();
    expect(worker.get(DataSource).options.extra).toMatchObject({ max: 2 });
    await expect(
      worker.get(RedisHealthService).ping(),
    ).resolves.toBeUndefined();
  });

  it("seeds the demo workspace idempotently without changing existing data", async () => {
    const db = app.get(DataSource);
    const existing = await db.query(
      "INSERT INTO workspaces(name) VALUES ('Existing workspace') RETURNING id",
    );
    const run = promisify(execFile);
    const env = { ...process.env, DEMO_SEED_ENABLED: "true" };
    await run(process.execPath, ["scripts/seed-demo.mjs"], { env });
    await run(process.execPath, ["scripts/seed-demo.mjs"], { env });
    expect(
      await db.query(
        "SELECT COUNT(*)::int AS count FROM opportunities o JOIN workspaces w ON w.id=o.workspace_id WHERE w.name='Demo workspace'",
      ),
    ).toEqual([{ count: 5 }]);
    expect(
      await db.query("SELECT name FROM workspaces WHERE id=$1", [
        existing[0].id,
      ]),
    ).toEqual([{ name: "Existing workspace" }]);
  });
});
