import { TypeOrmModuleOptions } from "@nestjs/typeorm";
import { Environment } from "../../config/environment";

export function databaseOptions(
  env: Environment,
  role: "api" | "worker",
): TypeOrmModuleOptions {
  return {
    type: "postgres",
    host: env.DATABASE_HOST,
    port: env.DATABASE_PORT,
    database: env.DATABASE_NAME,
    username: env.DATABASE_USER,
    password: env.DATABASE_PASSWORD,
    synchronize: false,
    migrationsRun: false,
    autoLoadEntities: true,
    extra: {
      max: role === "api" ? env.API_DB_POOL_SIZE : env.WORKER_DB_POOL_SIZE,
      connectionTimeoutMillis: 5000,
    },
  };
}
