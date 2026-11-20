import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";
@Injectable()
export class BulkRecoveryRepository {
  async scheduleOne(
    intervalMs: number,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows: { id: string; workspace_id: string }[] =
      await manager.query(`SELECT j.id,j.workspace_id FROM bulk_jobs j
      WHERE j.status IN ('queued','running') AND j.next_recovery_at<=clock_timestamp()
        AND (j.lease_owner IS NULL OR j.lease_expires_at<=clock_timestamp())
        AND NOT EXISTS (SELECT 1 FROM outbox_events e WHERE e.workspace_id=j.workspace_id AND e.job_id=j.id AND e.published_at IS NULL)
      ORDER BY j.next_recovery_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`);
    if (!rows.length) return false;
    const job = rows[0];
    await manager.query(
      `UPDATE bulk_jobs SET next_recovery_at=clock_timestamp()+($3::integer * interval '1 millisecond') WHERE workspace_id=$1 AND id=$2`,
      [job.workspace_id, job.id, intervalMs],
    );
    await manager.query(
      `INSERT INTO outbox_events(workspace_id,job_id,event_type) VALUES ($1,$2,'bulk_job_recovery')`,
      [job.workspace_id, job.id],
    );
    return true;
  }
}
