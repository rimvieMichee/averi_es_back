import { IsBoolean, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PageQuery } from '../../common/pagination/page.js';

const CODE = /^[A-Za-z0-9_-]{2,20}$/;

export class CreateEstablishmentDto {
  @IsString() @MinLength(2) @MaxLength(100) name!: string;
  @Matches(CODE) code!: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
}
export class UpdateEstablishmentDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateDepartmentDto {
  @IsString() @MinLength(2) @MaxLength(100) name!: string;
  @Matches(CODE) code!: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsUUID() managerEmployeeId?: string;
}
export class UpdateDepartmentDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsUUID() managerEmployeeId?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreatePositionDto {
  @IsString() @MinLength(2) @MaxLength(100) title!: string;
  @IsOptional() @IsString() @MaxLength(100) category?: string;
  @IsOptional() @IsString() @MaxLength(50) level?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}
export class UpdatePositionDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) title?: string;
  @IsOptional() @IsString() @MaxLength(100) category?: string;
  @IsOptional() @IsString() @MaxLength(50) level?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class OrgListQuery extends PageQuery {
  @IsOptional() @IsString() active?: string;
}
