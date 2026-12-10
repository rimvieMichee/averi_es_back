import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { PageQuery } from '../common/pagination/page.js';

export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export class PayoutLineDto {
  @IsUUID() employeeId!: string;
  // ========== Montant à verser : modifiable par rapport au salaire de base ==========
  @Matches(/^\d{1,16}(\.\d{1,2})?$/) amount!: string;
}
export class CreatePayoutDto {
  @Matches(MONTH) month!: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => PayoutLineDto) lines!: PayoutLineDto[];
}
export class RejectPayoutDto { @IsString() @MaxLength(300) reason!: string }
export class MarkPayoutDto {
  @IsBoolean() paid!: boolean;
  // ========== Sans identifiants : toutes les lignes (« tout cocher ») ==========
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID(undefined, { each: true }) lineIds?: string[];
}
export class PayoutListQuery extends PageQuery {
  @IsOptional() @IsIn(['PENDING_VALIDATION', 'VALIDATED', 'REJECTED']) status?: string;
  @IsOptional() @Matches(MONTH) month?: string;
}
export class CandidatesQuery { @IsOptional() @Matches(MONTH) month?: string }
