import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DelayedError, Job, UnrecoverableError, Worker } from "bullmq";
import { Environment } from "../../../config/environment";
import { BULK_QUEUE } from "../../../infrastructure/queue/queue.constants";
import { isBigintId } from "../../../common/bigint-id";
import { BulkRecoveryService } from "./bulk-recovery.service";
import { BulkProcessorService } from "./bulk-processor.service";
import { OutboxPublisherService } from "../publishers/outbox-publisher.service";

type Delivery = { workspaceId: string; jobId: string };
@Injectable()
export class WorkerRuntimeService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(WorkerRuntimeService.name);
  private worker?: Worker<Delivery>;
  private timer?: NodeJS.Timeout;
  private stopping = false;
  private publishing?: Promise<void>;
  constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly processor: BulkProcessorService,
    private readonly publisher: OutboxPublisherService,
    private readonly recovery: BulkRecoveryService,
  ) {}
  onModuleInit(): void {
    if (!this.config.get("BULK_PROCESSING_ENABLED", { infer: true })) {
      this.logger.log("Bulk processing disabled; outbox remains unpublished");
      return;
    }
    this.worker = new Worker<Delivery>(
      BULK_QUEUE,
      async (job: Job<Delivery>, token?: string) => {
        if (!isBigintId(job.data?.workspaceId) || !isBigintId(job.data?.jobId))
          throw new UnrecoverableError("Invalid queue job identifiers");
        const outcome = await this.processor.process(
          job.data.workspaceId,
          job.data.jobId,
          job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
          true,
        );
        if (outcome !== "done") {
          const delay =
            outcome === "busy"
              ? this.config.get("BULK_RESOURCE_RETRY_MS", { infer: true })
              : this.config.get("BULK_CHUNK_PACE_MS", { infer: true });
          await job.moveToDelayed(Date.now() + delay, token);
          throw new DelayedError();
        }
      },
      {
        connection: {
          host: this.config.get("REDIS_HOST", { infer: true }),
          port: this.config.get("REDIS_PORT", { infer: true }),
          username: this.config.get("REDIS_USERNAME", { infer: true }),
          password: this.config.get("REDIS_PASSWORD", { infer: true }),
          maxRetriesPerRequest: null,
        },
        concurrency: this.config.get("BULK_WORKER_CONCURRENCY", {
          infer: true,
        }),
      },
    );
    this.worker.on("error", (error) =>
      this.logger.error(`Worker error: ${error.message}`),
    );
    this.worker.on("failed", (job, error) => {
      this.logger.error(
        `Queue job ${job?.id ?? "unknown"} failed: ${error.message}`,
      );
    });
    this.schedule(0);
  }
  private schedule(delay: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.publishing = this.publish();
    }, delay);
  }
  private async publish(): Promise<void> {
    try {
      while (!this.stopping && (await this.recovery.scheduleOne())) {
        /* rediscover unfinished jobs */
      }
      while (!this.stopping && (await this.publisher.publishOne())) {
        /* drain due events */
      }
    } catch (error) {
      this.logger.error(
        `Outbox polling failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    } finally {
      this.schedule(
        this.config.get("OUTBOX_POLL_INTERVAL_MS", { infer: true }),
      );
    }
  }
  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    await this.publishing;
    await this.worker?.close();
  }
}
