import { IsIn, IsISO8601, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { PageQuery } from '../../common/pagination/page.js';

export class CreateContractDto {
  @IsString() @MinLength(2) @MaxLength(50) contractType!: string;
  @IsISO8601() startDate!: string;
  @IsOptional() @IsISO8601() endDate?: string;
  @IsOptional() @IsISO8601() trialEndDate?: string;
  @IsOptional() @IsString() @MaxLength(100) jobTitle?: string;
  // ========== Rémunération contractuelle : champ protégé (permission compensation.manage) ==========
  @IsOptional() @Matches(/^\d{1,16}(\.\d{1,2})?$/) contractualSalary?: string;
  @IsOptional() @IsIn(['DRAFT', 'ACTIVE']) status?: 'DRAFT' | 'ACTIVE';
}

export class UpdateContractDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(50) contractType?: string;
  @IsOptional() @IsISO8601() endDate?: string;
  @IsOptional() @IsISO8601() trialEndDate?: string;
  @IsOptional() @IsString() @MaxLength(100) jobTitle?: string;
}

export class RenewContractDto {
  @IsISO8601() startDate!: string;
  @IsOptional() @IsISO8601() endDate?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(50) contractType?: string;
  @IsOptional() @IsString() @MaxLength(100) jobTitle?: string;
}

export class TerminateContractDto {
  @IsISO8601() endDate!: string;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class ContractListQuery extends PageQuery {
  @IsOptional() @IsIn(['DRAFT', 'ACTIVE', 'EXPIRED', 'TERMINATED']) status?: string;
  @IsOptional() @IsString() @MaxLength(50) contractType?: string;
  @IsOptional() @IsUUID() employeeId?: string;
  // ========== Contrats actifs expirant dans N jours ==========
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) expiringInDays?: number;
}
