import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import { Environment } from "../../config/environment";

@Injectable()
export class RedisHealthService {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  async ping(): Promise<void> {
    const client = new Redis({
      host: this.config.get("REDIS_HOST", { infer: true }),
      port: this.config.get("REDIS_PORT", { infer: true }),
      username: this.config.get("REDIS_USERNAME", { infer: true }),
      password: this.config.get("REDIS_PASSWORD", { infer: true }),
      lazyConnect: true,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      connectTimeout: 3000,
      maxRetriesPerRequest: 1,
    });
    // ioredis emits an error as well as rejecting the command on connection failure.
    client.on("error", () => undefined);
    try {
      await client.connect();
      if ((await client.ping()) !== "PONG")
        throw new Error("Unexpected Redis response");
    } finally {
      client.disconnect();
    }
  }
}
