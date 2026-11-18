import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { EntityManager } from "typeorm";
@Injectable()
export class TransitionRepository {
  async record(
    workspaceId: string,
    opportunityId: string,
    fromStageId: string,
    toStageId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      "INSERT INTO opportunity_transitions (id, workspace_id, opportunity_id, from_stage_id, to_stage_id) VALUES ($1,$2,$3,$4,$5)",
      [randomUUID(), workspaceId, opportunityId, fromStageId, toStageId],
    );
  }
}
