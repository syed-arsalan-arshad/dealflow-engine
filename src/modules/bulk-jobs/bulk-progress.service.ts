import { Injectable, NotFoundException } from "@nestjs/common";
import { BulkProgressRepository } from "./repositories/bulk-progress.repository";
@Injectable()
export class BulkProgressService {
  constructor(private readonly jobs: BulkProgressRepository) {}
  async get(workspaceId: string, jobId: string) {
    const row = await this.jobs.find(workspaceId, jobId);
    if (!row) throw new NotFoundException("Bulk job not found");
    const terminal =
      row.applied + row.skipped_conflict + row.skipped_noop + row.failed;
    return {
      jobId: row.id,
      status: row.status,
      totalItems: row.total_items,
      applied: row.applied,
      skippedConflict: row.skipped_conflict,
      skippedNoop: row.skipped_noop,
      failed: row.failed,
      pending: row.pending,
      percentage:
        row.total_items === 0
          ? 100
          : Math.round((terminal / row.total_items) * 10000) / 100,
      createdAt: row.created_at,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      lastHeartbeat: row.last_heartbeat_at,
      lastError: row.last_error,
      lease: {
        owner: row.lease_owner,
        generation: row.lease_generation,
        expiresAt: row.lease_expires_at,
        expired: row.lease_expired,
      },
    };
  }
}
