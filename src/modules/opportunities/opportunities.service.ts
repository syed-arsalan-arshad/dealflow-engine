import { Injectable, NotFoundException } from "@nestjs/common";
import { DataSource } from "typeorm";
import {
  CreateOpportunityDto,
  ListOpportunitiesDto,
} from "./dto/opportunity.dto";
import {
  OpportunityRepository,
  OpportunityRow,
} from "./repositories/opportunity.repository";
import { StageRepository } from "../stages/repositories/stage.repository";
import { TransitionRepository } from "../transitions/repositories/transition.repository";

function response(row: OpportunityRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    stageId: row.stage_id,
    name: row.name,
    ownerId: row.owner_id,
    status: row.status,
    valueMinor: Number(row.value_minor),
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
@Injectable()
export class OpportunitiesService {
  constructor(
    private readonly db: DataSource,
    private readonly opportunities: OpportunityRepository,
    private readonly stages: StageRepository,
    private readonly transitions: TransitionRepository,
  ) {}
  async create(workspaceId: string, dto: CreateOpportunityDto) {
    return this.db.transaction(async (manager) => {
      if (!(await this.stages.exists(workspaceId, dto.stageId, manager)))
        throw new NotFoundException("Stage not found");
      return response(
        await this.opportunities.create(workspaceId, dto, manager),
      );
    });
  }
  async move(workspaceId: string, id: string, stageId: string) {
    return this.db.transaction(async (manager) => {
      const opportunity = await this.opportunities.lock(
        workspaceId,
        id,
        manager,
      );
      if (!opportunity) throw new NotFoundException("Opportunity not found");
      if (!(await this.stages.exists(workspaceId, stageId, manager)))
        throw new NotFoundException("Stage not found");
      if (opportunity.stage_id === stageId.toLowerCase())
        return response(opportunity);
      const updated = await this.opportunities.move(
        workspaceId,
        id,
        stageId,
        manager,
      );
      await this.transitions.record(
        workspaceId,
        id,
        opportunity.stage_id,
        stageId,
        manager,
      );
      return response(updated);
    });
  }
  async list(workspaceId: string, dto: ListOpportunitiesDto) {
    if (!(await this.stages.exists(workspaceId, dto.stageId)))
      throw new NotFoundException("Stage not found");
    const limit = dto.limit ?? 50;
    const rows = await this.opportunities.list(
      workspaceId,
      dto.stageId,
      limit,
      dto.after,
    );
    const items = rows.slice(0, limit);
    return {
      items: items.map(response),
      nextCursor: rows.length > limit ? items[items.length - 1].id : null,
    };
  }
}
