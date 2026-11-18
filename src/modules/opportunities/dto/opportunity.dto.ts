import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBigintId } from "../../../common/bigint-id";

export class CreateOpportunityDto {
  @ApiProperty({ example: "Acme renewal" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;
  @ApiProperty({ type: String, example: "1" }) @IsBigintId() stageId!: string;
  @ApiProperty({ example: "owner-1" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  ownerId!: string;
  @ApiProperty({ enum: ["open", "won", "lost", "abandoned"] })
  @IsIn(["open", "won", "lost", "abandoned"])
  status!: string;
  @ApiProperty({
    example: 12500,
    description: "Non-negative integer in minor currency units",
  })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  valueMinor!: number;
}
export class MoveStageDto {
  @ApiProperty({ type: String, example: "1" }) @IsBigintId() stageId!: string;
}
export class ListOpportunitiesDto {
  @ApiProperty({ type: String, example: "1" }) @IsBigintId() stageId!: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
  @ApiPropertyOptional({ type: String, example: "1" })
  @IsOptional()
  @IsBigintId()
  after?: string;
}
