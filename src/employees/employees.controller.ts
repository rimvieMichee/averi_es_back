import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PageQuery, paged } from '../common/pagination/page.js';
import { PERMISSIONS } from '../common/permissions.js';
import { PrismaService } from '../database/prisma.service.js';

// ========== Lecture minimale des employés : sert de référence d'isolation tenant (CRUD complet en phase 5) ==========
const SAFE_SELECT = { id: true, employeeNumber: true, firstName: true, lastName: true, status: true, hireDate: true } as const;

@Controller('employees')
export class EmployeesController {
  constructor(private readonly prisma: PrismaService) {}

  @RequirePermissions(PERMISSIONS.EMPLOYEES_READ)
  @Get()
  async list(@Ctx() ctx: AuthContext, @Query() q: PageQuery) {
    // ========== companyId vient TOUJOURS du contexte serveur ==========
    const where = {
      companyId: ctx.companyId!,
      ...(q.search ? { OR: [{ lastName: { contains: q.search, mode: 'insensitive' as const } }, { firstName: { contains: q.search, mode: 'insensitive' as const } }, { employeeNumber: { contains: q.search } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.employee.findMany({ where, select: SAFE_SELECT, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.employee.count({ where }),
    ]);
    return paged(items, total, q, { search: q.search });
  }

  @RequirePermissions(PERMISSIONS.EMPLOYEES_READ)
  @Get(':id')
  async get(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    // ========== Ressource d'une autre entreprise : 404, jamais 403 ==========
    const employee = await this.prisma.employee.findFirst({ where: { id, companyId: ctx.companyId! }, select: SAFE_SELECT });
    if (!employee) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ressource introuvable' });
    return employee;
  }
}
