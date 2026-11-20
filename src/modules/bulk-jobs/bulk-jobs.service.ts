import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { DataSource } from "typeorm";
import { StageRepository } from "../stages/repositories/stage.repository";
import { OutboxRepository } from "../../infrastructure/outbox/outbox.repository";
import { CreateBulkJobDto } from "./dto/create-bulk-job.dto";
import {
  BulkJobRepository,
  BulkJobRow,
} from "./repositories/bulk-job.repository";
import { BulkJobItemRepository } from "./repositories/bulk-job-item.repository";
import { IdempotencyRepository } from "./repositories/idempotency.repository";
import { hashBulkRequest, normalizeBulkRequest } from "./request-normalization";
class ExistingKey extends Error {}
function handle(workspaceId: string, job: BulkJobRow) {
  return {
    jobId: job.id,
    status: job.status,
    totalItems: job.total_items,
    progressUrl: `/workspaces/${workspaceId}/bulk-stage-moves/${job.id}`,
  };
}
@Injectable()
export class BulkJobsService {
  constructor(
    private readonly db: DataSource,
    private readonly jobs: BulkJobRepository,
    private readonly items: BulkJobItemRepository,
    private readonly keys: IdempotencyRepository,
    private readonly stages: StageRepository,
    private readonly outbox: OutboxRepository,
  ) {}
  async submit(
    workspaceId: string,
    key: string | undefined,
    dto: CreateBulkJobDto,
  ) {
    if (!key || !/^[\x21-\x7e]{1,200}$/.test(key))
      throw new BadRequestException(
        "Idempotency-Key must contain 1 to 200 visible ASCII characters",
      );
    const input = normalizeBulkRequest(dto);
    const hash = hashBulkRequest(input);
    const prior = await this.keys.find(workspaceId, key);
    if (prior) {
      if (prior.request_hash !== hash)
        throw new ConflictException(
          "Idempotency-Key was already used with a different request",
        );
      return handle(workspaceId, prior);
    }
    try {
      return await this.db.transaction(async (manager) => {
        // Validate before insertion so cross-tenant stage references yield a controlled 404.
        if (
          !(await this.stages.exists(
            workspaceId,
            input.destinationStageId,
            manager,
          ))
        )
          throw new NotFoundException("Destination stage not found");
        if (
          input.filters.stageId &&
          !(await this.stages.exists(
            workspaceId,
            input.filters.stageId,
            manager,
          ))
        )
          throw new NotFoundException("Filter stage not found");
        const job = await this.jobs.create(workspaceId, input, manager);
        if (!(await this.keys.reserve(workspaceId, key, hash, job.id, manager)))
          throw new ExistingKey();
        const count = await this.items.capture(
          workspaceId,
          job.id,
          input.filters,
          manager,
        );
        if (count > 50000)
          throw new UnprocessableEntityException(
            "Bulk selection exceeds 50000 opportunities",
          );
        const result = await this.jobs.setTotal(
          workspaceId,
          job.id,
          count,
          manager,
        );
        await this.outbox.create(workspaceId, job.id, manager);
        return handle(workspaceId, result);
      });
    } catch (error) {
      if (!(error instanceof ExistingKey)) throw error;
      // Read in a new transaction after rolling back the losing speculative job.
      const existing = await this.keys.find(workspaceId, key);
      if (!existing)
        throw new Error("Idempotency winner missing after conflict", {
          cause: error,
        });
      if (existing.request_hash !== hash)
        throw new ConflictException(
          "Idempotency-Key was already used with a different request",
        );
      return handle(workspaceId, existing);
    }
  }
}
