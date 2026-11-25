import { randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { Environment } from "../../../config/environment";
import {
  BulkProcessingRepository,
  Outcome,
} from "../repositories/bulk-processing.repository";

@Injectable()
export class BulkProcessorService {
  constructor(
    private readonly db: DataSource,
    private readonly repo: BulkProcessingRepository,
    private readonly config: ConfigService<Environment, true>,
  ) {}
  async process(
    workspaceId: string,
    jobId: string,
    finalAttempt = false,
    oneChunk = false,
  ): Promise<"done" | "busy" | "yield"> {
    const owner = randomBytes(16).toString("hex");
    const leaseMs = this.config.get("BULK_LEASE_MS", { infer: true });
    const generation = await this.repo.claimLease(
      workspaceId,
      jobId,
      owner,
      leaseMs,
    );
    if (!generation) return "done";
    if (generation === "busy") return "busy";
    let finished = false;
    try {
      while (!finished) {
        finished = await this.db.transaction(async (manager) => {
          await this.repo.configureTimeouts(leaseMs, manager);
          const job = await this.repo.lockJob(workspaceId, jobId, manager);
          if (
            !job ||
            ["completed", "completed_with_errors", "failed"].includes(
              job.status,
            )
          )
            return true;
          if (
            job.lease_owner !== owner ||
            job.lease_generation !== generation ||
            !job.lease_valid
          )
            return true;
          await this.repo.heartbeat(
            workspaceId,
            jobId,
            owner,
            generation,
            leaseMs,
            manager,
          );
          const items = await this.repo.lockPending(
            workspaceId,
            jobId,
            this.config.get("BULK_CHUNK_SIZE", { infer: true }),
            manager,
          );
          if (!items.length)
            return this.repo.finishIfDone(workspaceId, jobId, manager);
          const outcomes: Outcome[] = items.map((item) => ({
            itemId: item.item_id,
            opportunityId: item.opportunity_id,
            fromStageId: item.stage_id,
            status:
              item.current_version !== item.expected_version
                ? "skipped_conflict"
                : item.stage_id === job.destination_stage_id
                  ? "skipped_noop"
                  : "applied",
          }));
          const applied = outcomes.filter((item) => item.status === "applied");
          const updated = await this.repo.apply(
            workspaceId,
            jobId,
            job.destination_stage_id,
            applied.map((item) => item.itemId),
            manager,
          );
          if (updated !== applied.length)
            throw new Error(
              "Unexpected concurrent opportunity change during locked chunk",
            );
          await this.repo.recordTransitions(
            workspaceId,
            job.destination_stage_id,
            applied,
            manager,
          );
          await this.repo.markItems(workspaceId, jobId, outcomes, manager);
          await this.repo.heartbeat(
            workspaceId,
            jobId,
            owner,
            generation,
            leaseMs,
            manager,
          );
          const complete = await this.repo.finishIfDone(
            workspaceId,
            jobId,
            manager,
          );
          if (!complete && oneChunk)
            await this.repo.yieldLease(
              workspaceId,
              jobId,
              owner,
              generation,
              this.config.get("BULK_RECOVERY_INTERVAL_MS", { infer: true }),
              manager,
            );
          return complete;
        });
        if (!finished && oneChunk) return "yield";
      }
      return "done";
    } catch (error) {
      try {
        await this.repo.failAttempt(
          workspaceId,
          jobId,
          owner,
          generation,
          finalAttempt,
          error instanceof Error ? error.message : "Unknown worker failure",
        );
      } catch {
        /* expired lease is recovered by reconciliation */
      }
      throw error;
    }
  }
}
