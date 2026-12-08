import { Type } from 'class-transformer';
import {
  IsBoolean, IsEmail, IsEnum, IsIn, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination/page.js';

const MONEY = /^\d{1,16}(\.\d{1,2})?$/;

export class AdminInviteDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(1) @MaxLength(100) firstName!: string;
  @IsString() @MinLength(1) @MaxLength(100) lastName!: string;
  // ========== Fourni : compte créé avec ce mot de passe provisoire. Absent : invitation par e-mail ==========
  @IsOptional() @IsString() @MinLength(8) @MaxLength(200) temporaryPassword?: string;
}

export class CompanyIdentityDto {
  @IsString() @MinLength(2) @MaxLength(150) name!: string;
  @IsString() @MinLength(2) @MaxLength(200) legalName!: string;
  @IsOptional() @IsString() @MaxLength(100) sector?: string;
  @IsOptional() @IsString() @MaxLength(30) ifu?: string;
  @IsOptional() @IsString() @MaxLength(30) cnssNumber?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsEmail() contactEmail?: string;
  @IsOptional() @IsString() @MaxLength(30) contactPhone?: string;
}

export class CreateCompanyDto extends CompanyIdentityDto {
  @IsUUID() planId!: string;
  // ========== Date de début d'abonnement (par défaut : maintenant) ==========
  @IsOptional() @IsISO8601() startsAt?: string;
  @ValidateNested() @Type(() => AdminInviteDto) admin!: AdminInviteDto;
}

export class UpdateCompanyDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(200) legalName?: string;
  @IsOptional() @IsString() @MaxLength(100) sector?: string;
  @IsOptional() @IsString() @MaxLength(30) ifu?: string;
  @IsOptional() @IsString() @MaxLength(30) cnssNumber?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsEmail() contactEmail?: string;
  @IsOptional() @IsString() @MaxLength(30) contactPhone?: string;
}

export class CompanyStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED', 'ARCHIVED']) status!: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) reason?: string;
}

export class CompanyListQuery extends PageQuery {
  @IsOptional() @IsIn(['DRAFT', 'ACTIVE', 'SUSPENDED', 'ARCHIVED']) status?: string;
}

export class CreatePlanDto {
  @Matches(/^[A-Z0-9-]{3,30}$/) code!: string;
  @IsString() @MinLength(2) @MaxLength(100) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsEnum({ MONTHLY: 'MONTHLY', YEARLY: 'YEARLY' }) billingPeriod!: 'MONTHLY' | 'YEARLY';
  @Matches(MONEY) price!: string;
  @IsOptional() @IsObject() limits?: Record<string, unknown>;
}

export class UpdatePlanDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  // ========== Le prix modifié n'affecte pas les abonnements existants (priceSnapshot) ==========
  @IsOptional() @Matches(MONEY) price?: string;
  @IsOptional() @IsObject() limits?: Record<string, unknown>;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class AssignPlanDto {
  @IsUUID() planId!: string;
  // ========== Date d'effet du changement ; par défaut la fin de l'abonnement courant ==========
  @IsOptional() @IsISO8601() startsAt?: string;
}

export class SubscriptionListQuery extends PageQuery {
  @IsOptional() @IsIn(['PENDING', 'ACTIVE', 'GRACE', 'EXPIRED', 'SUSPENDED', 'CANCELLED']) status?: string;
}

export class RecordInvoicePaymentDto {
  @Matches(MONEY) amount!: string;
  @IsIn(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE']) method!: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE';
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  @IsOptional() @IsISO8601() paidAt?: string;
}

export class InvoiceListQuery extends PageQuery {
  @IsOptional() @IsIn(['DRAFT', 'ISSUED', 'PAID', 'VOID']) status?: string;
  @IsOptional() @IsUUID() companyId?: string;
}

export class AuditQuery extends PageQuery {
  @IsOptional() @IsString() @MaxLength(100) action?: string;
  @IsOptional() @IsUUID() companyId?: string;
}
