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
  };
}
