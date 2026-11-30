export interface Environment {
  NODE_ENV: "development" | "test" | "production";
  PORT: number;
  DATABASE_HOST: string;
  DATABASE_PORT: number;
  DATABASE_NAME: string;
  DATABASE_USER: string;
  DATABASE_PASSWORD: string;
  API_DB_POOL_SIZE: number;
  WORKER_DB_POOL_SIZE: number;
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_USERNAME?: string;
  REDIS_PASSWORD?: string;
  BULK_CHUNK_SIZE: number;
  BULK_WORKER_CONCURRENCY: number;
  OUTBOX_POLL_INTERVAL_MS: number;
  BULK_PROCESSING_ENABLED: boolean;
  BULK_LEASE_MS: number;
  BULK_RECOVERY_INTERVAL_MS: number;
  BULK_CHUNK_PACE_MS: number;
  BULK_RESOURCE_RETRY_MS: number;
}

export function validateEnvironment(
  input: Record<string, unknown>,
): Environment {
  const required = (key: string): string => {
    const value = input[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`${key} must be a non-empty string`);
    }
    return value;
  };
  const integer = (key: string, max: number): number => {
    const value = input[key];
    if (typeof value !== "string" && typeof value !== "number") {
      throw new Error(`${key} must be an integer between 1 and ${max}`);
    }
    const text = String(value);
    if (!/^[0-9]+$/.test(text)) {
      throw new Error(`${key} must be an integer between 1 and ${max}`);
    }
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
      throw new Error(`${key} must be an integer between 1 and ${max}`);
    }
    return parsed;
  };
  const nodeEnv = required("NODE_ENV");
  const optionalInt = (key: string, fallback: number, max: number): number =>
    input[key] === undefined ? fallback : integer(key, max);
  const pace = input.BULK_CHUNK_PACE_MS ?? "25";
  if (
    (typeof pace !== "string" && typeof pace !== "number") ||
    !/^[0-9]+$/.test(String(pace)) ||
    !Number.isSafeInteger(Number(pace)) ||
    Number(pace) > 5000
  )
    throw new Error("BULK_CHUNK_PACE_MS must be an integer between 0 and 5000");
  const enabled = input.BULK_PROCESSING_ENABLED ?? "true";
  if (enabled !== "true" && enabled !== "false")
    throw new Error("BULK_PROCESSING_ENABLED must be true or false");
  if (!["development", "test", "production"].includes(nodeEnv)) {
    throw new Error("NODE_ENV must be development, test or production");
  }
  return {
    NODE_ENV: nodeEnv as Environment["NODE_ENV"],
    PORT: integer("PORT", 65535),
    DATABASE_HOST: required("DATABASE_HOST"),
    DATABASE_PORT: integer("DATABASE_PORT", 65535),
    DATABASE_NAME: required("DATABASE_NAME"),
    DATABASE_USER: required("DATABASE_USER"),
    DATABASE_PASSWORD: required("DATABASE_PASSWORD"),
    API_DB_POOL_SIZE: integer("API_DB_POOL_SIZE", 100),
    WORKER_DB_POOL_SIZE: integer("WORKER_DB_POOL_SIZE", 100),
    REDIS_HOST: required("REDIS_HOST"),
    REDIS_PORT: integer("REDIS_PORT", 65535),
    REDIS_USERNAME:
      typeof input.REDIS_USERNAME === "string" && input.REDIS_USERNAME
        ? input.REDIS_USERNAME
        : undefined,
    REDIS_PASSWORD:
      typeof input.REDIS_PASSWORD === "string" && input.REDIS_PASSWORD
        ? input.REDIS_PASSWORD
        : undefined,
    BULK_CHUNK_SIZE: optionalInt("BULK_CHUNK_SIZE", 200, 1000),
    BULK_WORKER_CONCURRENCY: optionalInt("BULK_WORKER_CONCURRENCY", 1, 20),
    OUTBOX_POLL_INTERVAL_MS: optionalInt(
      "OUTBOX_POLL_INTERVAL_MS",
      1000,
      60000,
    ),
    BULK_PROCESSING_ENABLED: enabled === "true",
    BULK_CHUNK_PACE_MS: Number(pace),
    BULK_RESOURCE_RETRY_MS: optionalInt("BULK_RESOURCE_RETRY_MS", 100, 60000),
    BULK_LEASE_MS: optionalInt("BULK_LEASE_MS", 30000, 3600000),
    BULK_RECOVERY_INTERVAL_MS: optionalInt(
      "BULK_RECOVERY_INTERVAL_MS",
      30000,
      3600000,
    ),
  };
}
