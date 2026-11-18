import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";
import { NormalizedBulkRequest } from "../request-normalization";
export interface BulkJobRow {
  id: string;
  status:
    "queued" | "running" | "completed" | "completed_with_errors" | "failed";
  total_items: number;
}
@Injectable()
export class BulkJobRepository {
  async create(
    workspaceId: string,
    input: NormalizedBulkRequest,
    manager: EntityManager,
  ): Promise<BulkJobRow> {
    const rows: BulkJobRow[] = await manager.query(
      `INSERT INTO bulk_jobs(workspace_id,destination_stage_id,filters,status) VALUES ($1,$2,$3::jsonb,'queued') RETURNING id,status,total_items`,
      [workspaceId, input.destinationStageId, JSON.stringify(input.filters)],
    );
    return rows[0];
  }
  async setTotal(
    workspaceId: string,
    jobId: string,
    count: number,
    manager: EntityManager,
  ): Promise<BulkJobRow> {
    const rows: BulkJobRow[] = await manager.query(
      `WITH updated AS (UPDATE bulk_jobs SET total_items=$3, status=CASE WHEN $3::integer=0 THEN 'completed' ELSE 'queued' END, completed_at=CASE WHEN $3::integer=0 THEN now() ELSE NULL END WHERE workspace_id=$1 AND id=$2 RETURNING id,status,total_items) SELECT * FROM updated`,
      [workspaceId, jobId, count],
    );
    return rows[0];
  }
}
