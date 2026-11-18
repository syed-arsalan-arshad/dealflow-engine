import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";
@Injectable()
export class StageRepository {
  constructor(private readonly db: DataSource) {}
  async exists(
    workspaceId: string,
    stageId: string,
    manager: EntityManager = this.db.manager,
  ): Promise<boolean> {
    const rows: unknown[] = await manager.query(
      "SELECT 1 FROM stages WHERE workspace_id = $1 AND id = $2",
      [workspaceId, stageId],
    );
    return rows.length > 0;
  }
}
