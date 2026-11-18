import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateOpportunityDto {
  @ApiProperty({ example: "Acme renewal" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;
  @ApiProperty({ format: "uuid" }) @IsUUID() stageId!: string;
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
  @ApiProperty({ format: "uuid" }) @IsUUID() stageId!: string;
}
export class ListOpportunitiesDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() stageId!: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUUID()
  after?: string;
}
