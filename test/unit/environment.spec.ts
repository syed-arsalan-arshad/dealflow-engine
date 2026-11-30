import { validateEnvironment } from "../../src/config/environment";
import { databaseOptions } from "../../src/infrastructure/database/database.options";

const valid = {
  NODE_ENV: "test",
  PORT: "3000",
  DATABASE_HOST: "localhost",
  DATABASE_PORT: "5432",
  DATABASE_NAME: "dealflow",
  DATABASE_USER: "dealflow",
  DATABASE_PASSWORD: "secret",
  API_DB_POOL_SIZE: "10",
  WORKER_DB_POOL_SIZE: "5",
  REDIS_HOST: "localhost",
  REDIS_PORT: "6379",
};

describe("environment validation", () => {
  it("parses numeric settings and assigns independent pool limits", () => {
    const env = validateEnvironment(valid);
    expect(env.PORT).toBe(3000);
    expect(env.BULK_CHUNK_SIZE).toBe(200);
    expect(env.BULK_PROCESSING_ENABLED).toBe(true);
    expect(
      validateEnvironment({ ...valid, BULK_PROCESSING_ENABLED: "false" })
        .BULK_PROCESSING_ENABLED,
    ).toBe(false);
    expect(databaseOptions(env, "api").extra).toMatchObject({ max: 10 });
    expect(databaseOptions(env, "worker").extra).toMatchObject({ max: 5 });
    expect(databaseOptions(env, "api").synchronize).toBe(false);
  });
  it("accepts optional Redis credentials for hosted Redis", () => {
    expect(
      validateEnvironment({
        ...valid,
        REDIS_USERNAME: "default",
        REDIS_PASSWORD: "secret",
      }),
    ).toMatchObject({ REDIS_USERNAME: "default", REDIS_PASSWORD: "secret" });
  });
  it.each([
    ["DATABASE_PASSWORD", ""],
    ["PORT", "0"],
    ["PORT", "65536"],
    ["REDIS_PORT", "12x"],
    ["WORKER_DB_POOL_SIZE", "-1"],
    ["NODE_ENV", "unknown"],
    ["BULK_CHUNK_SIZE", "0"],
    ["BULK_PROCESSING_ENABLED", "yes"],
    ["BULK_LEASE_MS", "0"],
    ["BULK_RECOVERY_INTERVAL_MS", "0"],
    ["BULK_CHUNK_PACE_MS", "-1"],
    ["BULK_RESOURCE_RETRY_MS", "0"],
  ])("rejects invalid %s", (key, value) => {
    expect(() => validateEnvironment({ ...valid, [key]: value })).toThrow(key);
  });
});
