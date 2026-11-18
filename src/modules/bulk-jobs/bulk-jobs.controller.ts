import { Body, Controller, Headers, HttpCode, Post } from "@nestjs/common";
import { ApiHeader, ApiTags } from "@nestjs/swagger";
import { WorkspaceId } from "../../common/workspace";
import { CreateBulkJobDto } from "./dto/create-bulk-job.dto";
import { BulkJobsService } from "./bulk-jobs.service";
@ApiTags("bulk-stage-moves")
@ApiHeader({ name: "X-Workspace-Id", required: true })
@Controller("workspaces/:workspaceId/bulk-stage-moves")
export class BulkJobsController {
  constructor(private readonly jobs: BulkJobsService) {}
  @Post()
  @HttpCode(202)
  @ApiHeader({ name: "Idempotency-Key", required: true })
  submit(
    @WorkspaceId() workspaceId: string,
    @Headers("idempotency-key") key: string | undefined,
    @Body() dto: CreateBulkJobDto,
  ) {
    return this.jobs.submit(workspaceId, key, dto);
  }
}
