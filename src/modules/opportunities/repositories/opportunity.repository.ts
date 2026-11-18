import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DataSource, EntityManager } from "typeorm";
import { CreateOpportunityDto } from "../dto/opportunity.dto";

export interface OpportunityRow {
  id: string;
  workspace_id: string;
  stage_id: string;
  name: string;
  owner_id: string;
  status: string;
  value_minor: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}
@Injectable()
export class OpportunityRepository {
  constructor(private readonly db: DataSource) {}
  async create(
    workspaceId: string,
    input: CreateOpportunityDto,
    manager: EntityManager,
  ): Promise<OpportunityRow> {
    const rows: OpportunityRow[] = await manager.query(
      "INSERT INTO opportunities (id, workspace_id, stage_id, name, owner_id, status, value_minor) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [
        randomUUID(),
        workspaceId,
        input.stageId,
        input.name,
        input.ownerId,
        input.status,
        input.valueMinor,
      ],
    );
    return rows[0];
  }
  async lock(
    workspaceId: string,
    id: string,
    manager: EntityManager,
  ): Promise<OpportunityRow | undefined> {
    const rows: OpportunityRow[] = await manager.query(
      "SELECT * FROM opportunities WHERE workspace_id = $1 AND id = $2 FOR UPDATE",
      [workspaceId, id],
    );
    return rows[0];
  }
  async move(
    workspaceId: string,
    id: string,
    stageId: string,
    manager: EntityManager,
  ): Promise<OpportunityRow> {
    const rows: OpportunityRow[] = await manager.query(
      "WITH updated AS (UPDATE opportunities SET stage_id = $3, version = version + 1, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING *) SELECT * FROM updated",
      [workspaceId, id, stageId],
    );
    return rows[0];
  }
  async list(
    workspaceId: string,
    stageId: string,
    limit: number,
    after?: string,
  ): Promise<OpportunityRow[]> {
    return this.db.manager.query(
      "SELECT * FROM opportunities WHERE workspace_id = $1 AND stage_id = $2 AND ($3::uuid IS NULL OR id > $3::uuid) ORDER BY id LIMIT $4",
      [workspaceId, stageId, after ?? null, limit + 1],
    ) as Promise<OpportunityRow[]>;
  }
}
