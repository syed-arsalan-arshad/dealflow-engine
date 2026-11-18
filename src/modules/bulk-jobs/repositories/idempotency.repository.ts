import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";
import { BulkJobRow } from "./bulk-job.repository";
@Injectable()
export class IdempotencyRepository {
  constructor(private readonly db: DataSource) {}
  async reserve(
    workspaceId: string,
    key: string,
    hash: string,
    jobId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows: { id: string }[] = await manager.query(
      `INSERT INTO idempotency_keys(workspace_id,key,request_hash,job_id) VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id,key) DO NOTHING RETURNING id`,
      [workspaceId, key, hash, jobId],
    );
    return rows.length === 1;
  }
  async find(
    workspaceId: string,
    key: string,
  ): Promise<(BulkJobRow & { request_hash: string }) | undefined> {
    const rows: (BulkJobRow & { request_hash: string })[] = await this.db.query(
      `SELECT j.id,j.status,j.total_items,k.request_hash FROM idempotency_keys k JOIN bulk_jobs j ON j.workspace_id=k.workspace_id AND j.id=k.job_id WHERE k.workspace_id=$1 AND k.key=$2`,
      [workspaceId, key],
    );
    return rows[0];
  }
}
