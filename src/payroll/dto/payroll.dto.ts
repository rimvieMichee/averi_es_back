import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { PageQuery } from '../../common/pagination/page.js';

export class CreatePeriodDto {
  @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(12) month!: number;
}
export class PeriodListQuery extends PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() year?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) month?: number;
  @IsOptional() @IsIn(['DRAFT', 'CALCULATING', 'NEEDS_REVIEW', 'SUBMITTED', 'REJECTED', 'APPROVED', 'PAYMENT_IN_PROGRESS', 'CLOSED', 'CANCELLED']) status?: string;
}
export class VariableDto {
  @IsUUID() employeeId!: string;
  @IsUUID() componentId!: string;
  @Matches(/^\d{1,16}(\.\d{1,2})?$/) amount!: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}
export class SetVariablesDto {
  @IsArray() @ArrayMaxSize(5000) @ValidateNested({ each: true }) @Type(() => VariableDto) items!: VariableDto[];
}
export class CalculateDto {
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsUUID('all', { each: true }) employeeIds?: string[];
}
export class ResultsQuery extends PageQuery {
  @IsOptional() @IsIn(['true', 'false']) anomalies?: string;
}
