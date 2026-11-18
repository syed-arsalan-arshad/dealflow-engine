import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBigintId } from "../../../common/bigint-id";

export class BulkFiltersDto {
  @ApiPropertyOptional({ type: String, example: "1" })
  @IsOptional()
  @IsBigintId()
  stageId?: string;
  @ApiPropertyOptional({ example: "owner-1" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  ownerId?: string;
  @ApiPropertyOptional({ enum: ["open", "won", "lost", "abandoned"] })
  @IsOptional()
  @IsIn(["open", "won", "lost", "abandoned"])
  status?: string;
  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  minValueMinor?: number;
  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  maxValueMinor?: number;
  @ApiPropertyOptional({ example: "2025-01-01T00:00:00Z" })
  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/)
  createdFrom?: string;
  @ApiPropertyOptional({ example: "2026-01-01T00:00:00Z" })
  @IsOptional()
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/)
  createdTo?: string;
}
export class CreateBulkJobDto {
  @ApiProperty({ type: String, example: "2" })
  @IsBigintId()
  destinationStageId!: string;
  @ApiPropertyOptional({ type: BulkFiltersDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => BulkFiltersDto)
  filters?: BulkFiltersDto;
}
