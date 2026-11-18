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
import { AppModule } from "../../src/app.module";
import { OpportunityFoundation1795132800000 } from "../../src/infrastructure/database/migrations/1795132800000-OpportunityFoundation";
import { TransitionRepository } from "../../src/modules/transitions/repositories/transition.repository";

const ws = randomUUID(),
  other = randomUUID(),
  stageA = randomUUID(),
  stageB = randomUUID(),
  otherStage = randomUUID();
const payload = {
  name: "Deal",
  ownerId: "owner-1",
  status: "open",
  valueMinor: 12500,
  stageId: stageA,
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
    await db.query("INSERT INTO workspaces(id,name) VALUES ($1,$2),($3,$4)", [
      ws,
      "one",
      other,
      "two",
    ]);
    await db.query(
      "INSERT INTO stages(id,workspace_id,name,position) VALUES ($1,$2,$3,0),($4,$2,$5,1),($6,$7,$8,0)",
      [stageA, ws, "New", stageB, "Won", otherStage, other, "Other"],
    );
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
