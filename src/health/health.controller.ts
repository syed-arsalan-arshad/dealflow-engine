import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { HealthRepository } from "../infrastructure/database/health.repository";
import { RedisHealthService } from "../infrastructure/queue/redis-health.service";

@ApiTags("health")
@Controller("health")
export class HealthController {
  constructor(
    private readonly healthRepository: HealthRepository,
    private readonly redis: RedisHealthService,
  ) {}

  @Get("live")
  @ApiOperation({ summary: "Check that the API process responds" })
  live(): { status: "ok" } {
    return { status: "ok" };
  }

  @Get("ready")
  @ApiOperation({ summary: "Check PostgreSQL and Redis connectivity" })
  @ApiResponse({ status: 503, description: "A dependency is unavailable" })
  async ready(): Promise<{ status: "ok"; postgres: "ok"; redis: "ok" }> {
    try {
      await this.healthRepository.ping();
      await this.redis.ping();
      return { status: "ok", postgres: "ok", redis: "ok" };
    } catch {
      throw new ServiceUnavailableException({ status: "unavailable" });
    }
  }
}
