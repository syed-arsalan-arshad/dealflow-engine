import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiHeader, ApiParam, ApiTags } from "@nestjs/swagger";
import { BigintIdPipe } from "../../common/bigint-id";
import { WorkspaceId } from "../../common/workspace";
import {
  CreateOpportunityDto,
  ListOpportunitiesDto,
  MoveStageDto,
} from "./dto/opportunity.dto";
import { OpportunitiesService } from "./opportunities.service";
@ApiTags("opportunities")
@ApiHeader({ name: "X-Workspace-Id", required: true })
@ApiParam({ name: "workspaceId", type: String, example: "1" })
@Controller("workspaces/:workspaceId/opportunities")
export class OpportunitiesController {
  constructor(private readonly service: OpportunitiesService) {}
  @Post() create(
    @WorkspaceId() workspaceId: string,
    @Body() dto: CreateOpportunityDto,
  ) {
    return this.service.create(workspaceId, dto);
  }
  @Patch(":opportunityId/stage") move(
    @WorkspaceId() workspaceId: string,
    @Param("opportunityId", new BigintIdPipe()) id: string,
    @Body() dto: MoveStageDto,
  ) {
    return this.service.move(workspaceId, id, dto.stageId);
  }
  @Get() list(
    @WorkspaceId() workspaceId: string,
    @Query() dto: ListOpportunitiesDto,
  ) {
    return this.service.list(workspaceId, dto);
  }
}
