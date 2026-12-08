import { Type } from 'class-transformer';
import {
  IsBoolean, IsEmail, IsIn, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination/page.js';
import { CreateContractDto } from '../../contracts/dto/contract.dto.js';

export class AssignmentDto {
  @IsUUID() establishmentId!: string;
  @IsUUID() departmentId!: string;
  @IsUUID() positionId!: string;
  @IsOptional() @IsUUID() managerEmployeeId?: string;
}

export class NewAssignmentDto extends AssignmentDto {
  @IsISO8601() effectiveFrom!: string;
}

export class InitialSalaryDto {
  @Matches(/^\d{1,16}(\.\d{1,2})?$/) baseSalary!: string;
}

export class CreateEmployeeDto {
  // ========== Matricule : généré si absent ; unique par entreprise ==========
  @IsOptional() @Matches(/^[A-Za-z0-9._-]{1,30}$/) employeeNumber?: string;
  @IsString() @MinLength(1) @MaxLength(100) firstName!: string;
  @IsString() @MinLength(1) @MaxLength(100) lastName!: string;
  @IsOptional() @IsISO8601() birthDate?: string;
  @IsOptional() @IsString() @MaxLength(20) gender?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsISO8601() hireDate!: string;
  @IsOptional() @IsObject() emergencyContact?: Record<string, string>;
  @IsOptional() @IsString() @MaxLength(30) cnssNumber?: string;
  @ValidateNested() @Type(() => AssignmentDto) assignment!: AssignmentDto;
  @IsOptional() @ValidateNested() @Type(() => CreateContractDto) contract?: CreateContractDto;
  // ========== Rémunération initiale : exige la permission compensation.manage ==========
  @IsOptional() @ValidateNested() @Type(() => InitialSalaryDto) initialSalary?: InitialSalaryDto;
  // ========== Invitation à l'espace employé (nécessite email) ==========
  @IsOptional() @IsBoolean() inviteToPortal?: boolean;
}

export class UpdateEmployeeDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) firstName?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) lastName?: string;
  @IsOptional() @IsISO8601() birthDate?: string;
  @IsOptional() @IsString() @MaxLength(20) gender?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsISO8601() hireDate?: string;
  @IsOptional() @IsObject() emergencyContact?: Record<string, string>;
  @IsOptional() @IsString() @MaxLength(30) cnssNumber?: string;
}

export class ChangeStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED', 'NOTICE', 'EXITED']) status!: 'ACTIVE' | 'SUSPENDED' | 'NOTICE' | 'EXITED';
  @IsOptional() @IsISO8601() exitDate?: string;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class EmployeeAccountDto {
  @IsString() @MinLength(8) @MaxLength(200) temporaryPassword!: string;
}

export class EmployeeListQuery extends PageQuery {
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'NOTICE', 'EXITED']) status?: string;
  @IsOptional() @IsUUID() departmentId?: string;
  @IsOptional() @IsUUID() establishmentId?: string;
  @IsOptional() @IsUUID() positionId?: string;
  @IsOptional() @IsIn(['lastName', 'employeeNumber', 'hireDate']) sort?: 'lastName' | 'employeeNumber' | 'hireDate';
  @IsOptional() @IsIn(['asc', 'desc']) dir?: 'asc' | 'desc';
}
