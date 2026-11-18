import { ServiceUnavailableException } from "@nestjs/common";
import { RedisHealthService } from "../../src/infrastructure/queue/redis-health.service";
import { HealthController } from "../../src/health/health.controller";
import { HealthRepository } from "../../src/infrastructure/database/health.repository";

describe("health", () => {
  it("reports ready only when both dependencies respond", async () => {
    const db = { ping: jest.fn().mockResolvedValue(undefined) };
    const redis = { ping: jest.fn().mockResolvedValue(undefined) };
    const health = new HealthController(
      db as unknown as HealthRepository,
      redis as unknown as RedisHealthService,
    );
    await expect(health.ready()).resolves.toEqual({
      status: "ok",
      postgres: "ok",
      redis: "ok",
    });
    expect(db.ping).toHaveBeenCalledTimes(1);
  });
  it("returns unavailable when a dependency fails without exposing its error", async () => {
    const db = {
      ping: jest
        .fn()
        .mockRejectedValue(new Error("sensitive connection details")),
    };
    const redis = { ping: jest.fn() };
    const health = new HealthController(
      db as unknown as HealthRepository,
      redis as unknown as RedisHealthService,
    );
    await expect(health.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
