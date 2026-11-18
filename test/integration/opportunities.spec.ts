import "reflect-metadata";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { GenericContainer, StartedTestContainer } from "testcontainers";
import request from "supertest";
import { DataSource } from "typeorm";
import { randomUUID } from "node:crypto";
import { MigrationLedgerIdentity1795305600000 } from "../../src/infrastructure/database/migrations/1795305600000-MigrationLedgerIdentity";
import { BigintIdentities1795219200000 } from "../../src/infrastructure/database/migrations/1795219200000-BigintIdentities";
import { AppModule } from "../../src/app.module";
import { OpportunityFoundation1795132800000 } from "../../src/infrastructure/database/migrations/1795132800000-OpportunityFoundation";
import { TransitionRepository } from "../../src/modules/transitions/repositories/transition.repository";

let ws: string,
  other: string,
  stageA: string,
  stageB: string,
  otherStage: string;
const payload = {
  name: "Deal",
  ownerId: "owner-1",
  status: "open",
  valueMinor: 12500,
  stageId: "",
};
describe("opportunities API with real PostgreSQL", () => {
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
      API_DB_POOL_SIZE: "3",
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
    try {
      await new OpportunityFoundation1795132800000().up(runner);
    } finally {
      await runner.release();
    }
    // A real legacy UUID dataset checks that migration preserves references and data.
    const legacyWs = randomUUID(),
      legacyStageA = randomUUID(),
      legacyStageB = randomUUID(),
      legacyOpportunity = randomUUID();
    await db.query("INSERT INTO workspaces(id,name) VALUES ($1,$2)", [
      legacyWs,
      "legacy",
    ]);
    await db.query(
      "INSERT INTO stages(id,workspace_id,name,position) VALUES ($1,$2,$3,0),($4,$2,$5,1)",
      [legacyStageA, legacyWs, "legacy-new", legacyStageB, "legacy-qualified"],
    );
    await db.query(
      "INSERT INTO opportunities(id,workspace_id,stage_id,name,owner_id,status,value_minor,version) VALUES ($1,$2,$3,$4,$5,$6,$7,2)",
      [
        legacyOpportunity,
        legacyWs,
        legacyStageB,
        "legacy-deal",
        "owner",
        "open",
        100,
      ],
    );
    await db.query(
      "INSERT INTO opportunity_transitions(id,workspace_id,opportunity_id,from_stage_id,to_stage_id) VALUES ($1,$2,$3,$4,$5)",
      [randomUUID(), legacyWs, legacyOpportunity, legacyStageA, legacyStageB],
    );
    const upgrade = db.createQueryRunner();
    await upgrade.startTransaction();
    try {
      await new BigintIdentities1795219200000().up(upgrade);
      await upgrade.commitTransaction();
    } catch (error) {
      await upgrade.rollbackTransaction();
      throw error;
    } finally {
      await upgrade.release();
    }
    const workspaces = (await db.query(
      "INSERT INTO workspaces(name) VALUES ($1),($2) RETURNING id",
      ["one", "two"],
    )) as { id: string }[];
    ws = workspaces[0].id;
    other = workspaces[1].id;
    const stages = (await db.query(
      "INSERT INTO stages(workspace_id,name,position) VALUES ($1,$2,0),($1,$3,1),($4,$5,0) RETURNING id",
      [ws, "New", "Won", other, "Other"],
    )) as { id: string }[];
    stageA = stages[0].id;
    stageB = stages[1].id;
    otherStage = stages[2].id;
    payload.stageId = stageA;
  });
  afterAll(async () => {
    if (app) await app.close();
    if (redis) await redis.stop();
    if (postgres) await postgres.stop();
    process.env = originalEnv;
  });
  const url = () => `/workspaces/${ws}/opportunities`;
  async function create() {
    return (
      await request(app.getHttpServer())
        .post(url())
        .set("X-Workspace-Id", ws)
        .send(payload)
        .expect(201)
    ).body as { id: string; version: number };
  }

  it("preserves legacy opportunity and transition relationships and creates identity columns", async () => {
    const rows = await db.query(
      `SELECT w.name AS workspace, o.name, o.version, s.name AS stage, f.name AS from_stage, t.name AS to_stage FROM opportunities o JOIN workspaces w ON w.id=o.workspace_id JOIN stages s ON s.workspace_id=o.workspace_id AND s.id=o.stage_id JOIN opportunity_transitions h ON h.workspace_id=o.workspace_id AND h.opportunity_id=o.id JOIN stages f ON f.workspace_id=h.workspace_id AND f.id=h.from_stage_id JOIN stages t ON t.workspace_id=h.workspace_id AND t.id=h.to_stage_id WHERE w.name=$1`,
      ["legacy"],
    );
    expect(rows).toEqual([
      {
        workspace: "legacy",
        name: "legacy-deal",
        version: "2",
        stage: "legacy-qualified",
        from_stage: "legacy-new",
        to_stage: "legacy-qualified",
      },
    ]);
    const columns = await db.query(
      `SELECT table_name, data_type, identity_generation FROM information_schema.columns WHERE table_schema='public' AND column_name='id' AND table_name IN ('workspaces','stages','opportunities','opportunity_transitions') ORDER BY table_name`,
    );
    expect(columns).toHaveLength(4);
    for (const column of columns as {
      data_type: string;
      identity_generation: string;
    }[]) {
      expect(column.data_type).toBe("bigint");
      expect(column.identity_generation).toBe("ALWAYS");
    }
    await expect(
      db.query("INSERT INTO workspaces(id,name) VALUES (99,'not allowed')"),
    ).rejects.toThrow();
  });
  it("upgrades the TypeORM migration ledger without losing its history", async () => {
    await db.query(
      "CREATE TABLE migrations (id SERIAL PRIMARY KEY, timestamp bigint NOT NULL, name varchar NOT NULL)",
    );
    await db.query(
      "INSERT INTO migrations(timestamp,name) VALUES (1, 'previous')",
    );
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await new MigrationLedgerIdentity1795305600000().up(runner);
      await runner.commitTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
    const metadata = await db.query(
      "SELECT data_type, identity_generation FROM information_schema.columns WHERE table_name='migrations' AND column_name='id'",
    );
    expect(metadata).toEqual([
      { data_type: "bigint", identity_generation: "ALWAYS" },
    ]);
    const rows = await db.query(
      "INSERT INTO migrations(timestamp,name) VALUES (2, 'next') RETURNING id",
    );
    expect(rows[0].id).toBe("2");
    expect(await db.query("SELECT name FROM migrations ORDER BY id")).toEqual([
      { name: "previous" },
      { name: "next" },
    ]);
  });
  it("validates BIGINT IDs without losing precision", async () => {
    await request(app.getHttpServer())
      .get(`/workspaces/9223372036854775808/opportunities`)
      .set("X-Workspace-Id", "9223372036854775808")
      .query({ stageId: stageA })
      .expect(400);
    await request(app.getHttpServer())
      .get(`/workspaces/9223372036854775807/opportunities`)
      .set("X-Workspace-Id", "9223372036854775807")
      .query({ stageId: stageA })
      .expect(404);
    await request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", ws)
      .send({ ...payload, stageId: "01" })
      .expect(400);
    await request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", ws)
      .send({ ...payload, stageId: 1 })
      .expect(400);
  });
  it("creates and atomically moves an opportunity, recording history and a no-op correctly", async () => {
    const created = await create();
    expect(created.version).toBe(1);
    const moved = await request(app.getHttpServer())
      .patch(`${url()}/${created.id}/stage`)
      .set("X-Workspace-Id", ws)
      .send({ stageId: stageB })
      .expect(200);
    expect(moved.body).toMatchObject({
      stageId: stageB,
      version: 2,
      valueMinor: 12500,
    });
    const history = (await db.query(
      "SELECT from_stage_id, to_stage_id FROM opportunity_transitions WHERE opportunity_id=$1",
      [created.id],
    )) as { from_stage_id: string; to_stage_id: string }[];
    expect(history).toEqual([{ from_stage_id: stageA, to_stage_id: stageB }]);
    await request(app.getHttpServer())
      .patch(`${url()}/${created.id}/stage`)
      .set("X-Workspace-Id", ws)
      .send({ stageId: stageB })
      .expect(200)
      .expect(({ body }) => {
        expect(body.version).toBe(2);
      });
    expect(
      await db.query(
        "SELECT id FROM opportunity_transitions WHERE opportunity_id=$1",
        [created.id],
      ),
    ).toHaveLength(1);
  });
  it("serializes concurrent manual moves to the same destination", async () => {
    const created = await create();
    const move = () =>
      request(app.getHttpServer())
        .patch(`${url()}/${created.id}/stage`)
        .set("X-Workspace-Id", ws)
        .send({ stageId: stageB })
        .expect(200);
    const [first, second] = await Promise.all([move(), move()]);
    expect(first.body.version).toBe(2);
    expect(second.body.version).toBe(2);
    const history = await db.query(
      "SELECT id FROM opportunity_transitions WHERE opportunity_id=$1",
      [created.id],
    );
    expect(history).toHaveLength(1);
  });
  it("rolls back the update when recording the transition fails", async () => {
    const created = await create();
    const spy = jest
      .spyOn(app.get(TransitionRepository), "record")
      .mockRejectedValueOnce(new Error("injected failure"));
    try {
      await request(app.getHttpServer())
        .patch(`${url()}/${created.id}/stage`)
        .set("X-Workspace-Id", ws)
        .send({ stageId: stageB })
        .expect(500);
    } finally {
      spy.mockRestore();
    }
    const rows = (await db.query(
      "SELECT stage_id, version FROM opportunities WHERE id=$1",
      [created.id],
    )) as { stage_id: string; version: string }[];
    expect(rows).toEqual([{ stage_id: stageA, version: "1" }]);
    expect(
      await db.query(
        "SELECT id FROM opportunity_transitions WHERE opportunity_id=$1",
        [created.id],
      ),
    ).toHaveLength(0);
  });
  it("rejects invalid input, wrong headers and cross-workspace access", async () => {
    const created = await create();
    await request(app.getHttpServer()).post(url()).send(payload).expect(400);
    await request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", other)
      .send(payload)
      .expect(400);
    await request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", ws)
      .send({ ...payload, valueMinor: -1 })
      .expect(400);
    await request(app.getHttpServer())
      .post(url())
      .set("X-Workspace-Id", ws)
      .send({ ...payload, stageId: otherStage })
      .expect(404);
    await request(app.getHttpServer())
      .patch(`${url()}/${created.id}/stage`)
      .set("X-Workspace-Id", ws)
      .send({ stageId: otherStage })
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/workspaces/${other}/opportunities/${created.id}/stage`)
      .set("X-Workspace-Id", other)
      .send({ stageId: otherStage })
      .expect(404);
    await expect(
      db.query("UPDATE opportunities SET stage_id=$1 WHERE id=$2", [
        otherStage,
        created.id,
      ]),
    ).rejects.toThrow();
  });
  it("returns stable, non-overlapping pages within the requested workspace and stage", async () => {
    await create();
    await create();
    await create();
    const first = await request(app.getHttpServer())
      .get(url())
      .set("X-Workspace-Id", ws)
      .query({ stageId: stageA, limit: 2 })
      .expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(first.body.nextCursor).toBe(first.body.items[1].id);
    const second = await request(app.getHttpServer())
      .get(url())
      .set("X-Workspace-Id", ws)
      .query({ stageId: stageA, limit: 2, after: first.body.nextCursor })
      .expect(200);
    expect(second.body.items.length).toBeGreaterThan(0);
    const firstIds = first.body.items.map((item: { id: string }) => item.id);
    for (const item of second.body.items as {
      id: string;
      workspaceId: string;
      stageId: string;
    }[]) {
      expect(firstIds).not.toContain(item.id);
      expect(item.workspaceId).toBe(ws);
      expect(item.stageId).toBe(stageA);
    }
  });
});
