import "reflect-metadata";
import { ConsoleLogger, Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { RedisHealthService } from "./infrastructure/queue/redis-health.service";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(
    AppModule.forRole("worker"),
    {
      logger: new ConsoleLogger({ json: true }),
    },
  );
  app.enableShutdownHooks();
  try {
    await app.get(RedisHealthService).ping();
    Logger.log(
      "Worker foundation connected; no processor is registered yet",
      "Worker",
    );
  } catch (error) {
    await app.close();
    throw error;
  }
}
bootstrap().catch((error: unknown) => {
  console.error(
    JSON.stringify({ event: "worker_start_failed", error: String(error) }),
  );
  process.exitCode = 1;
});
