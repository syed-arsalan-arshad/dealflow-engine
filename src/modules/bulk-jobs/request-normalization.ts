import { BadRequestException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { BulkFiltersDto, CreateBulkJobDto } from "./dto/create-bulk-job.dto";
export interface NormalizedBulkRequest {
  destinationStageId: string;
  filters: BulkFiltersDto;
}
export function normalizeBulkRequest(
  input: CreateBulkJobDto,
): NormalizedBulkRequest {
  const f = input.filters ?? {};
  if (
    f.minValueMinor != null &&
    f.maxValueMinor != null &&
    f.minValueMinor > f.maxValueMinor
  )
    throw new BadRequestException(
      "minValueMinor must not exceed maxValueMinor",
    );
  if (
    f.createdFrom != null &&
    f.createdTo != null &&
    Date.parse(f.createdFrom) > Date.parse(f.createdTo)
  )
    throw new BadRequestException("createdFrom must not be after createdTo");
  const filters: BulkFiltersDto = {};
  if (f.stageId != null) filters.stageId = f.stageId;
  if (f.ownerId != null) filters.ownerId = f.ownerId;
  if (f.status != null) filters.status = f.status;
  if (f.minValueMinor != null) filters.minValueMinor = f.minValueMinor;
  if (f.maxValueMinor != null) filters.maxValueMinor = f.maxValueMinor;
  if (f.createdFrom != null)
    filters.createdFrom = new Date(f.createdFrom).toISOString();
  if (f.createdTo != null)
    filters.createdTo = new Date(f.createdTo).toISOString();
  return { destinationStageId: input.destinationStageId, filters };
}
export function hashBulkRequest(request: NormalizedBulkRequest): string {
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}
