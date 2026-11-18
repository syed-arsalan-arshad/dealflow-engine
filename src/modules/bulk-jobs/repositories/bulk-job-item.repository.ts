import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";
import { BulkFiltersDto } from "../dto/create-bulk-job.dto";
@Injectable()
export class BulkJobItemRepository {
  async capture(
    workspaceId: string,
    jobId: string,
    filters: BulkFiltersDto,
    manager: EntityManager,
  ): Promise<number> {
    const rows: { count: string }[] = await manager.query(
      `WITH selected AS (
      SELECT o.id, o.version FROM opportunities o
      WHERE o.workspace_id=$1
        AND ($3::bigint IS NULL OR o.stage_id=$3)
        AND ($4::text IS NULL OR o.owner_id=$4)
        AND ($5::text IS NULL OR o.status=$5)
        AND ($6::bigint IS NULL OR o.value_minor >= $6)
        AND ($7::bigint IS NULL OR o.value_minor <= $7)
        AND ($8::timestamptz IS NULL OR o.created_at >= $8)
        AND ($9::timestamptz IS NULL OR o.created_at <= $9)
      ORDER BY o.id LIMIT 50001
    ), inserted AS (
      INSERT INTO bulk_job_items(workspace_id,job_id,opportunity_id,expected_version)
      SELECT $1,$2,id,version FROM selected RETURNING id
    ) SELECT count(*)::text AS count FROM inserted`,
      [
        workspaceId,
        jobId,
        filters.stageId ?? null,
        filters.ownerId ?? null,
        filters.status ?? null,
        filters.minValueMinor ?? null,
        filters.maxValueMinor ?? null,
        filters.createdFrom ?? null,
        filters.createdTo ?? null,
      ],
    );
    return Number(rows[0].count);
  }
}
