import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequireAnyPermission, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { EmployeeAccountDto, ChangeStatusDto, CreateEmployeeDto, EmployeeListQuery, NewAssignmentDto, UpdateEmployeeDto } from './dto/employee.dto.js';
import { EmployeesService } from './employees.service.js';

const READ = [P.EMPLOYEES_READ, P.EMPLOYEES_READ_LIMITED] as const;

@Controller('employees')
export class EmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  @RequireAnyPermission(...READ) @Get()
  list(@Ctx() c: AuthContext, @Query() q: EmployeeListQuery) { return this.employees.list(c, q); }

  @RequirePermissions(P.EMPLOYEES_CREATE) @Post()
  create(@Ctx() c: AuthContext, @Body() d: CreateEmployeeDto) { return this.employees.create(c, d); }

  @RequireAnyPermission(...READ) @Get(':id')
  get(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.employees.get(c, id); }

  @RequirePermissions(P.EMPLOYEES_UPDATE) @Patch(':id')
  update(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateEmployeeDto) { return this.employees.update(c, id, d); }

  @RequirePermissions(P.EMPLOYEES_UPDATE) @HttpCode(200) @Post(':id/status')
  status(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: ChangeStatusDto) { return this.employees.changeStatus(c, id, d); }

  @RequirePermissions(P.EMPLOYEES_READ) @Get(':id/history')
  history(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.employees.history(c, id); }

  @RequirePermissions(P.EMPLOYEES_READ) @Get(':id/assignments')
  assignments(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.employees.assignments(c, id); }

  @RequirePermissions(P.EMPLOYEES_UPDATE) @Post(':id/assignments')
  assign(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: NewAssignmentDto) { return this.employees.assign(c, id, d); }

  @RequirePermissions(P.EMPLOYEES_UPDATE) @HttpCode(200) @Post(':id/invite')
  invite(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.employees.invite(c, id); }

  @RequirePermissions(P.EMPLOYEES_UPDATE) @HttpCode(200) @Post(':id/account')
  account(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: EmployeeAccountDto) { return this.employees.createAccount(c, id, d.temporaryPassword); }

  @RequirePermissions(P.EMPLOYEES_UPDATE) @HttpCode(200) @Post(':id/deactivate-access')
  deactivate(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.employees.deactivateAccess(c, id); }
}
