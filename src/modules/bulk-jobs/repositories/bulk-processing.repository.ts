import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

export interface ProcessingJob {
  id: string;
  workspace_id: string;
  destination_stage_id: string;
  status: string;
  lease_owner: string | null;
  lease_generation: string;
  lease_valid: boolean;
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
      "SELECT id,workspace_id,destination_stage_id,status,lease_owner,lease_generation,COALESCE(lease_expires_at>clock_timestamp(),false) AS lease_valid FROM bulk_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [workspaceId, jobId],
    );
    return rows[0];
  }
  async configureTimeouts(
    leaseMs: number,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      "SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$2,true)",
      [`${Math.max(5000, leaseMs * 2)}ms`, `${Math.max(1000, leaseMs)}ms`],
    );
  }
  async claimLease(
    workspaceId: string,
    jobId: string,
    owner: string,
    leaseMs: number,
  ): Promise<string | undefined> {
    return this.db.transaction(async (manager) => {
      // All lease admissions share this transaction-scoped lock; no network call happens while held.
      const gate: { locked: boolean }[] = await manager.query(
        "SELECT pg_try_advisory_xact_lock(641752,6) AS locked",
      );
      if (!gate[0].locked) return "busy";
      // Never clear a lease if its chunk still holds the job row lock.
      await manager.query(`WITH expired AS (
        SELECT id FROM bulk_jobs WHERE lease_owner IS NOT NULL AND lease_expires_at <= clock_timestamp()
          AND status IN ('queued','running') ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 100
      ) UPDATE bulk_jobs j SET lease_owner=NULL,lease_expires_at=NULL,status='queued' FROM expired e WHERE j.id=e.id`);
      const target: { status: string; lease_owner: string | null }[] =
        await manager.query(
          "SELECT status,lease_owner FROM bulk_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE SKIP LOCKED",
          [workspaceId, jobId],
        );
      if (!target.length) {
        const existing: { status: string }[] = await manager.query(
          "SELECT status FROM bulk_jobs WHERE workspace_id=$1 AND id=$2",
          [workspaceId, jobId],
        );
        return existing.length &&
          ["queued", "running"].includes(existing[0].status)
          ? "busy"
          : undefined;
      }
      if (!["queued", "running"].includes(target[0].status)) return undefined;
      if (target[0].lease_owner) return "busy";
      const workspace: { busy: boolean }[] = await manager.query(
        "SELECT EXISTS(SELECT 1 FROM bulk_jobs WHERE workspace_id=$1 AND lease_owner IS NOT NULL) AS busy",
        [workspaceId],
      );
      if (workspace[0].busy) return "busy";
      const capacity: { active: number; maximum: number }[] =
        await manager.query(
          "SELECT (SELECT count(*)::int FROM bulk_jobs WHERE lease_owner IS NOT NULL) AS active, max_active AS maximum FROM bulk_concurrency_policy WHERE singleton=true",
        );
      if (!capacity.length) throw new Error("Bulk concurrency policy missing");
      if (capacity[0].active >= capacity[0].maximum) return "busy";
      const rows: { lease_generation: string }[] = await manager.query(
        `WITH claimed AS (
        UPDATE bulk_jobs SET status='running',started_at=COALESCE(started_at,now()),lease_owner=$3,
          lease_generation=lease_generation+1,last_heartbeat_at=clock_timestamp(),last_error=NULL,
          lease_expires_at=clock_timestamp()+($4::integer * interval '1 millisecond')
        WHERE workspace_id=$1 AND id=$2 AND status IN ('queued','running') AND lease_owner IS NULL RETURNING lease_generation
      ) SELECT lease_generation FROM claimed`,
        [workspaceId, jobId, owner, leaseMs],
      );
      return rows[0]?.lease_generation ?? "busy";
    });
  }
  async yieldLease(
    workspaceId: string,
    jobId: string,
    owner: string,
    generation: string,
    recoveryMs: number,
    manager: EntityManager,
  ): Promise<void> {
    const rows: { id: string }[] = await manager.query(
      `WITH yielded AS (UPDATE bulk_jobs SET status='queued',lease_owner=NULL,lease_expires_at=NULL,
      next_recovery_at=clock_timestamp()+($5::integer * interval '1 millisecond')
      WHERE workspace_id=$1 AND id=$2 AND lease_owner=$3 AND lease_generation=$4 AND status='running' RETURNING id) SELECT id FROM yielded`,
      [workspaceId, jobId, owner, generation, recoveryMs],
    );
    if (rows.length !== 1) throw new Error("Lease lost while yielding chunk");
  }
  async heartbeat(
    workspaceId: string,
    jobId: string,
    owner: string,
    generation: string,
    leaseMs: number,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE bulk_jobs SET last_heartbeat_at=clock_timestamp(),lease_expires_at=clock_timestamp()+($5::integer * interval '1 millisecond') WHERE workspace_id=$1 AND id=$2 AND lease_owner=$3 AND lease_generation=$4`,
      [workspaceId, jobId, owner, generation, leaseMs],
    );
  }
  async failAttempt(
    workspaceId: string,
    jobId: string,
    owner: string,
    generation: string,
    finalAttempt: boolean,
    message: string,
  ): Promise<void> {
    await this.db.query(
      `UPDATE bulk_jobs SET lease_owner=NULL,lease_expires_at=NULL,last_error=$6,
      status=CASE WHEN $5::boolean THEN 'failed' ELSE 'queued' END,
      completed_at=CASE WHEN $5::boolean THEN clock_timestamp() ELSE NULL END
      WHERE workspace_id=$1 AND id=$2 AND lease_owner=$3 AND lease_generation=$4 AND status='running'`,
      [
        workspaceId,
        jobId,
        owner,
        generation,
        finalAttempt,
        message.slice(0, 1000),
      ],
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
      "UPDATE bulk_jobs SET status=$3,completed_at=now(),lease_owner=NULL,lease_expires_at=NULL WHERE workspace_id=$1 AND id=$2 AND status IN ('queued','running')",
      [
        workspaceId,
        jobId,
        failed[0].exists ? "completed_with_errors" : "completed",
      ],
    );
    return true;
  }
}
