import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

export interface ProcessingJob {
  id: string;
  workspace_id: string;
  destination_stage_id: string;
  status: string;
}
export interface LockedItem {
  item_id: string;
  opportunity_id: string;
  expected_version: string;
  current_version: string;
  stage_id: string;
}
export interface Outcome {
  itemId: string;
  opportunityId: string;
  fromStageId: string;
  status: "applied" | "skipped_conflict" | "skipped_noop";
}

@Injectable()
export class BulkProcessingRepository {
  constructor(private readonly db: DataSource) {}
  async lockJob(
    workspaceId: string,
    jobId: string,
    manager: EntityManager,
  ): Promise<ProcessingJob | undefined> {
    const rows: ProcessingJob[] = await manager.query(
      "SELECT id,workspace_id,destination_stage_id,status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [workspaceId, jobId],
    );
    return rows[0];
  }
  async markRunning(
    workspaceId: string,
    jobId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      "UPDATE bulk_jobs SET status='running', started_at=COALESCE(started_at,now()) WHERE workspace_id=$1 AND id=$2 AND status IN ('queued','running')",
      [workspaceId, jobId],
    );
  }
  async lockPending(
    workspaceId: string,
    jobId: string,
    limit: number,
    manager: EntityManager,
  ): Promise<LockedItem[]> {
    return manager.query(
      `SELECT i.id AS item_id, i.opportunity_id, i.expected_version, o.version AS current_version, o.stage_id
      FROM bulk_job_items i JOIN opportunities o ON o.workspace_id=i.workspace_id AND o.id=i.opportunity_id
      WHERE i.workspace_id=$1 AND i.job_id=$2 AND i.status='pending'
      ORDER BY i.id LIMIT $3 FOR UPDATE OF i,o`,
      [workspaceId, jobId, limit],
    ) as Promise<LockedItem[]>;
  }
  async apply(
    workspaceId: string,
    jobId: string,
    targetStage: string,
    ids: string[],
    manager: EntityManager,
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const rows: { id: string }[] = await manager.query(
      `WITH updated AS (
      UPDATE opportunities o SET stage_id=$3,version=o.version+1,updated_at=now()
      FROM bulk_job_items i WHERE i.workspace_id=$1 AND i.job_id=$2 AND i.id=ANY($4::bigint[])
      AND i.status='pending' AND o.workspace_id=i.workspace_id AND o.id=i.opportunity_id
      AND o.version=i.expected_version AND o.stage_id<>$3::bigint RETURNING o.id
    ) SELECT id FROM updated`,
      [workspaceId, jobId, targetStage, ids],
    );
    return rows.length;
  }
  async recordTransitions(
    workspaceId: string,
    targetStage: string,
    applied: Outcome[],
    manager: EntityManager,
  ): Promise<void> {
    if (applied.length === 0) return;
    await manager.query(
      `INSERT INTO opportunity_transitions(workspace_id,opportunity_id,from_stage_id,to_stage_id,bulk_job_item_id)
      SELECT $1,x.opportunity_id,x.from_stage_id,$2,x.item_id FROM unnest($3::bigint[],$4::bigint[],$5::bigint[]) AS x(item_id,opportunity_id,from_stage_id)`,
      [
        workspaceId,
        targetStage,
        applied.map((x) => x.itemId),
        applied.map((x) => x.opportunityId),
        applied.map((x) => x.fromStageId),
      ],
    );
  }
  async markItems(
    workspaceId: string,
    jobId: string,
    outcomes: Outcome[],
    manager: EntityManager,
  ): Promise<void> {
    const updated: { id: string }[] = await manager.query(
      `WITH updated AS (UPDATE bulk_job_items i SET status=x.status,attempts=i.attempts+1,processed_at=now(),last_error=NULL
      FROM unnest($3::bigint[],$4::text[]) AS x(id,status)
      WHERE i.workspace_id=$1 AND i.job_id=$2 AND i.id=x.id AND i.status='pending' RETURNING i.id) SELECT id FROM updated`,
      [
        workspaceId,
        jobId,
        outcomes.map((x) => x.itemId),
        outcomes.map((x) => x.status),
      ],
    );
    if (updated.length !== outcomes.length)
      throw new Error("Not all locked items were checkpointed");
  }
  async finishIfDone(
    workspaceId: string,
    jobId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const pending: { exists: boolean }[] = await manager.query(
      "SELECT EXISTS(SELECT 1 FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2 AND status='pending') AS exists",
      [workspaceId, jobId],
    );
    if (pending[0].exists) return false;
    const failed: { exists: boolean }[] = await manager.query(
      "SELECT EXISTS(SELECT 1 FROM bulk_job_items WHERE workspace_id=$1 AND job_id=$2 AND status='failed') AS exists",
      [workspaceId, jobId],
    );
    await manager.query(
      "UPDATE bulk_jobs SET status=$3,completed_at=now() WHERE workspace_id=$1 AND id=$2 AND status IN ('queued','running')",
      [
        workspaceId,
        jobId,
        failed[0].exists ? "completed_with_errors" : "completed",
      ],
    );
    return true;
  }
  async markFailed(
    workspaceId: string,
    jobId: string,
    message: string,
  ): Promise<void> {
    await this.db.query(
      "UPDATE bulk_jobs SET status='failed',last_error=$3,completed_at=now() WHERE workspace_id=$1 AND id=$2 AND status IN ('queued','running')",
      [workspaceId, jobId, message.slice(0, 1000)],
    );
  }
}
