import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequireAnyPermission, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import {
  CreateDepartmentDto, CreateEstablishmentDto, CreatePositionDto, OrgListQuery, UpdateDepartmentDto, UpdateEstablishmentDto, UpdatePositionDto,
} from './dto/org.dto.js';
import { OrganizationService } from './organization.service.js';

// ========== Lecture : tout profil RH/paie/direction ; écriture : ORGANIZATION_MANAGE (admin, RH) ==========
const READ = [P.ORGANIZATION_MANAGE, P.EMPLOYEES_READ, P.EMPLOYEES_READ_LIMITED] as const;

@Controller()
export class OrganizationController {
  constructor(private readonly org: OrganizationService) {}

  @RequireAnyPermission(...READ) @Get('establishments')
  listEstablishments(@Ctx() c: AuthContext, @Query() q: OrgListQuery) { return this.org.list('establishment', c, q); }
  @RequirePermissions(P.ORGANIZATION_MANAGE) @Post('establishments')
  createEstablishment(@Ctx() c: AuthContext, @Body() d: CreateEstablishmentDto) { return this.org.createEstablishment(c, d); }
  @RequirePermissions(P.ORGANIZATION_MANAGE) @Patch('establishments/:id')
  updateEstablishment(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateEstablishmentDto) { return this.org.updateEstablishment(c, id, d); }

  @RequireAnyPermission(...READ) @Get('departments')
  listDepartments(@Ctx() c: AuthContext, @Query() q: OrgListQuery) { return this.org.list('department', c, q); }
  @RequirePermissions(P.ORGANIZATION_MANAGE) @Post('departments')
  createDepartment(@Ctx() c: AuthContext, @Body() d: CreateDepartmentDto) { return this.org.createDepartment(c, d); }
  @RequirePermissions(P.ORGANIZATION_MANAGE) @Patch('departments/:id')
  updateDepartment(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateDepartmentDto) { return this.org.updateDepartment(c, id, d); }

  @RequireAnyPermission(...READ) @Get('positions')
  listPositions(@Ctx() c: AuthContext, @Query() q: OrgListQuery) { return this.org.list('position', c, q); }
  @RequirePermissions(P.ORGANIZATION_MANAGE) @Post('positions')
  createPosition(@Ctx() c: AuthContext, @Body() d: CreatePositionDto) { return this.org.createPosition(c, d); }
  @RequirePermissions(P.ORGANIZATION_MANAGE) @Patch('positions/:id')
  updatePosition(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdatePositionDto) { return this.org.updatePosition(c, id, d); }
}
