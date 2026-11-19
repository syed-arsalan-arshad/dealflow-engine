import { Injectable, Logger } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { DataSource } from "typeorm";
import { BULK_QUEUE } from "../../../infrastructure/queue/queue.constants";
import { OutboxPublisherRepository } from "../../../infrastructure/outbox/outbox-publisher.repository";
@Injectable()
export class OutboxPublisherService {
  private readonly logger = new Logger(OutboxPublisherService.name);
  constructor(
    private readonly db: DataSource,
    private readonly outbox: OutboxPublisherRepository,
    @InjectQueue(BULK_QUEUE) private readonly queue: Queue,
  ) {}
  async publishOne(): Promise<boolean> {
    return this.db.transaction(async (manager) => {
      const event = await this.outbox.lockDue(manager);
      if (!event) return false;
      try {
        await this.queue.add(
          "process-bulk-job",
          { workspaceId: event.workspace_id, jobId: event.job_id },
          {
            jobId: `outbox-${event.id}`,
            attempts: 5,
            backoff: { type: "exponential", delay: 1000 },
          },
        );
      } catch (error) {
        this.logger.warn(
          `Outbox delivery failed for event ${event.id}: ${error instanceof Error ? error.message : "unknown error"}`,
        );
        await this.outbox.retryLater(event.id, event.attempts, manager);
        return true;
      }
      await this.outbox.published(event.id, manager);
      return true;
    });
  }
}
