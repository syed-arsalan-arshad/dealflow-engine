import {
  Body,
  Controller,
  Get,
  Param,
  Headers,
  HttpCode,
  Post,
} from "@nestjs/common";
import { ApiHeader, ApiParam, ApiTags } from "@nestjs/swagger";
import { BigintIdPipe } from "../../common/bigint-id";
import { BulkProgressService } from "./bulk-progress.service";
import { WorkspaceId } from "../../common/workspace";
import { CreateBulkJobDto } from "./dto/create-bulk-job.dto";
import { BulkJobsService } from "./bulk-jobs.service";
@ApiTags("bulk-stage-moves")
@ApiHeader({ name: "X-Workspace-Id", required: true })
@ApiParam({ name: "workspaceId", type: String, example: "1" })
@Controller("workspaces/:workspaceId/bulk-stage-moves")
export class BulkJobsController {
  constructor(
    private readonly jobs: BulkJobsService,
    private readonly progress: BulkProgressService,
  ) {}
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
  @Get(":jobId")
  getProgress(
    @WorkspaceId() workspaceId: string,
    @Param("jobId", new BigintIdPipe()) jobId: string,
  ) {
    return this.progress.get(workspaceId, jobId);
  }
}
