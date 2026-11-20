import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { BULK_QUEUE } from "../../infrastructure/queue/queue.constants";
import { OutboxPublisherRepository } from "../../infrastructure/outbox/outbox-publisher.repository";
import { OutboxPublisherService } from "./publishers/outbox-publisher.service";
import { BulkProcessingRepository } from "./repositories/bulk-processing.repository";
import { BulkProcessorService } from "./processors/bulk-processor.service";
import { BulkRecoveryService } from "./processors/bulk-recovery.service";
import { BulkRecoveryRepository } from "./repositories/bulk-recovery.repository";
import { WorkerRuntimeService } from "./processors/worker-runtime.service";
@Module({
  imports: [BullModule.registerQueue({ name: BULK_QUEUE })],
  providers: [
    OutboxPublisherRepository,
    OutboxPublisherService,
    BulkProcessingRepository,
    BulkProcessorService,
    WorkerRuntimeService,
    BulkRecoveryService,
    BulkRecoveryRepository,
  ],
})
export class BulkWorkerModule {}
