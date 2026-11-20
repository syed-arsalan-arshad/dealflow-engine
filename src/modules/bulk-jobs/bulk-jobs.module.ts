import { Module } from "@nestjs/common";
import { StageRepository } from "../stages/repositories/stage.repository";
import { OutboxRepository } from "../../infrastructure/outbox/outbox.repository";
import { BulkJobRepository } from "./repositories/bulk-job.repository";
import { BulkJobItemRepository } from "./repositories/bulk-job-item.repository";
import { IdempotencyRepository } from "./repositories/idempotency.repository";
import { BulkJobsService } from "./bulk-jobs.service";
import { BulkProgressRepository } from "./repositories/bulk-progress.repository";
import { BulkProgressService } from "./bulk-progress.service";
import { BulkJobsController } from "./bulk-jobs.controller";
@Module({
  controllers: [BulkJobsController],
  providers: [
    BulkJobsService,
    BulkProgressService,
    BulkProgressRepository,
    BulkJobRepository,
    BulkJobItemRepository,
    IdempotencyRepository,
    StageRepository,
    OutboxRepository,
  ],
})
export class BulkJobsModule {}
