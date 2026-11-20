import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
export interface JobProgressRow {
  id: string;
  status: string;
  total_items: number;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  last_heartbeat_at: Date | null;
  lease_owner: string | null;
  lease_generation: string;
  lease_expires_at: Date | null;
  lease_expired: boolean;
  last_error: string | null;
  applied: number;
  skipped_conflict: number;
  skipped_noop: number;
  failed: number;
  pending: number;
}
@Injectable()
export class BulkProgressRepository {
  constructor(private readonly db: DataSource) {}
  async find(
    workspaceId: string,
    jobId: string,
  ): Promise<JobProgressRow | undefined> {
    const rows: JobProgressRow[] = await this.db.query(
      `SELECT j.id,j.status,j.total_items,j.created_at,j.started_at,j.completed_at,j.last_heartbeat_at,
      j.lease_owner,j.lease_generation,j.lease_expires_at,COALESCE(j.lease_expires_at <= statement_timestamp(),false) AS lease_expired,j.last_error,
      count(i.id) FILTER (WHERE i.status='applied')::int AS applied,
      count(i.id) FILTER (WHERE i.status='skipped_conflict')::int AS skipped_conflict,
      count(i.id) FILTER (WHERE i.status='skipped_noop')::int AS skipped_noop,
      count(i.id) FILTER (WHERE i.status='failed')::int AS failed,
      count(i.id) FILTER (WHERE i.status='pending')::int AS pending
      FROM bulk_jobs j LEFT JOIN bulk_job_items i ON i.workspace_id=j.workspace_id AND i.job_id=j.id
      WHERE j.workspace_id=$1 AND j.id=$2 GROUP BY j.id`,
      [workspaceId, jobId],
    );
    return rows[0];
  }
}
