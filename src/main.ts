import "reflect-metadata";
import { ConsoleLogger, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module";
import { Environment } from "./config/environment";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule.forRole("api"), {
    logger: new ConsoleLogger({ json: true }),
  });
  app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle("Dealflow API").setVersion("0.1").build(),
  );
  SwaggerModule.setup("docs", app, document);
  const config = app.get(ConfigService<Environment, true>);
  await app.listen(config.get("PORT", { infer: true }), "0.0.0.0");
}
bootstrap().catch((error: unknown) => {
  console.error(
    JSON.stringify({ event: "api_start_failed", error: String(error) }),
  );
  process.exitCode = 1;
});
