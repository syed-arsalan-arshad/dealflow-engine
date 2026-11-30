import { DynamicModule, Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import { Environment, validateEnvironment } from "./config/environment";
import { databaseOptions } from "./infrastructure/database/database.options";
import { HealthRepository } from "./infrastructure/database/health.repository";
import { BULK_QUEUE } from "./infrastructure/queue/queue.constants";
import { HealthController } from "./health/health.controller";
import { OpportunitiesModule } from "./modules/opportunities/opportunities.module";
import { BulkJobsModule } from "./modules/bulk-jobs/bulk-jobs.module";
import { BulkWorkerModule } from "./modules/bulk-jobs/bulk-worker.module";
import { RedisHealthService } from "./infrastructure/queue/redis-health.service";

@Module({})
export class AppModule {
  static forRole(role: "api" | "worker"): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
        TypeOrmModule.forRootAsync({
          inject: [ConfigService],
          useFactory: (config: ConfigService<Environment, true>) =>
            databaseOptions(configToEnvironment(config), role),
        }),
        BullModule.forRootAsync({
          inject: [ConfigService],
          useFactory: (config: ConfigService<Environment, true>) => ({
            connection: {
              host: config.get("REDIS_HOST", { infer: true }),
              port: config.get("REDIS_PORT", { infer: true }),
              username: config.get("REDIS_USERNAME", { infer: true }),
              password: config.get("REDIS_PASSWORD", { infer: true }),
              maxRetriesPerRequest: 1,
              connectTimeout: 5000,
              enableOfflineQueue: false,
            },
          }),
        }),
        BullModule.registerQueue({ name: BULK_QUEUE }),
        ...(role === "api"
          ? [OpportunitiesModule, BulkJobsModule]
          : [BulkWorkerModule]),
      ],
      controllers: role === "api" ? [HealthController] : [],
      providers: [HealthRepository, RedisHealthService],
    };
  }
}

function configToEnvironment(
  config: ConfigService<Environment, true>,
): Environment {
  return {
    NODE_ENV: config.get("NODE_ENV", { infer: true }),
    PORT: config.get("PORT", { infer: true }),
    DATABASE_HOST: config.get("DATABASE_HOST", { infer: true }),
    DATABASE_PORT: config.get("DATABASE_PORT", { infer: true }),
    DATABASE_NAME: config.get("DATABASE_NAME", { infer: true }),
    DATABASE_USER: config.get("DATABASE_USER", { infer: true }),
    DATABASE_PASSWORD: config.get("DATABASE_PASSWORD", { infer: true }),
    API_DB_POOL_SIZE: config.get("API_DB_POOL_SIZE", { infer: true }),
    WORKER_DB_POOL_SIZE: config.get("WORKER_DB_POOL_SIZE", { infer: true }),
    REDIS_HOST: config.get("REDIS_HOST", { infer: true }),
    REDIS_PORT: config.get("REDIS_PORT", { infer: true }),
    REDIS_USERNAME: config.get("REDIS_USERNAME", { infer: true }),
    REDIS_PASSWORD: config.get("REDIS_PASSWORD", { infer: true }),
    BULK_CHUNK_SIZE: config.get("BULK_CHUNK_SIZE", { infer: true }),
    BULK_WORKER_CONCURRENCY: config.get("BULK_WORKER_CONCURRENCY", {
      infer: true,
    }),
    OUTBOX_POLL_INTERVAL_MS: config.get("OUTBOX_POLL_INTERVAL_MS", {
      infer: true,
    }),
    BULK_PROCESSING_ENABLED: config.get("BULK_PROCESSING_ENABLED", {
      infer: true,
    }),
    BULK_CHUNK_PACE_MS: config.get("BULK_CHUNK_PACE_MS", { infer: true }),
    BULK_RESOURCE_RETRY_MS: config.get("BULK_RESOURCE_RETRY_MS", {
      infer: true,
    }),
    BULK_LEASE_MS: config.get("BULK_LEASE_MS", { infer: true }),
    BULK_RECOVERY_INTERVAL_MS: config.get("BULK_RECOVERY_INTERVAL_MS", {
      infer: true,
    }),
  };
}
