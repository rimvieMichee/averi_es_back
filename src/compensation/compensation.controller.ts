import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { IsBoolean, IsIn, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { CompensationService } from './compensation.service.js';

const MONEY = /^\d{1,16}(\.\d{1,2})?$/;
class SalaryDto { @Matches(MONEY) baseSalary!: string; @IsISO8601() effectiveFrom!: string; @IsOptional() @IsString() @MaxLength(200) reason?: string }
class CreateComponentDto {
  @Matches(/^[A-Za-z0-9_]{2,30}$/) code!: string;
  @IsString() @MinLength(2) @MaxLength(100) label!: string;
  @IsIn(['EARNING', 'EMPLOYEE_DEDUCTION', 'EMPLOYEE_CONTRIBUTION', 'EMPLOYER_CONTRIBUTION', 'INFORMATION']) type!: string;
  @IsIn(['FIXED', 'VARIABLE']) nature!: string;
  @IsOptional() @IsBoolean() inGross?: boolean;
  @IsOptional() @IsBoolean() taxable?: boolean;
  @IsOptional() @IsIn(['HALF_UP', 'HALF_EVEN', 'DOWN', 'UP']) roundingMethod?: string;
}
class UpdateComponentDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) label?: string;
  @IsOptional() @IsBoolean() inGross?: boolean;
  @IsOptional() @IsBoolean() taxable?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class AssignDto { @IsUUID() componentId!: string; @Matches(MONEY) amount!: string; @IsISO8601() effectiveFrom!: string }
class EndDto { @IsISO8601() effectiveTo!: string }

@Controller()
export class CompensationController {
  constructor(private readonly comp: CompensationService) {}

  @RequirePermissions(P.COMPENSATION_READ) @Get('employees/:id/salaries')
  salaries(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.comp.salaries(c, id); }
  @RequirePermissions(P.COMPENSATION_MANAGE) @Post('employees/:id/salaries')
  setSalary(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: SalaryDto) { return this.comp.setSalary(c, id, d); }

  @RequirePermissions(P.COMPENSATION_READ) @Get('salary-components')
  components(@Ctx() c: AuthContext) { return this.comp.components(c); }
  @RequirePermissions(P.COMPENSATION_MANAGE) @Post('salary-components')
  createComponent(@Ctx() c: AuthContext, @Body() d: CreateComponentDto) { return this.comp.createComponent(c, d); }
  @RequirePermissions(P.COMPENSATION_MANAGE) @Patch('salary-components/:id')
  updateComponent(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateComponentDto) { return this.comp.updateComponent(c, id, d); }

  @RequirePermissions(P.COMPENSATION_READ) @Get('employees/:id/components')
  employeeComponents(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.comp.employeeComponents(c, id); }
  @RequirePermissions(P.COMPENSATION_MANAGE) @Post('employees/:id/components')
  assign(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: AssignDto) { return this.comp.assignComponent(c, id, d); }
  @RequirePermissions(P.COMPENSATION_MANAGE) @HttpCode(200) @Post('employees/:id/components/:rowId/end')
  end(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('rowId', ParseUUIDPipe) rowId: string, @Body() d: EndDto) { return this.comp.endComponent(c, id, rowId, d.effectiveTo); }
}
