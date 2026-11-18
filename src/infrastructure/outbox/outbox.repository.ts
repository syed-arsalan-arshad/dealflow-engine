import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";
@Injectable()
export class OutboxRepository {
  async create(
    workspaceId: string,
    jobId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO outbox_events(workspace_id,job_id,event_type) VALUES ($1,$2,'bulk_job_created')`,
      [workspaceId, jobId],
    );
  }
}
