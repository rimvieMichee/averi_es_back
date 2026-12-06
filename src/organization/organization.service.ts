import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound, uniqueToConflict } from '../common/errors.js';
import { paged } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';
import type {
  CreateDepartmentDto, CreateEstablishmentDto, CreatePositionDto, OrgListQuery, UpdateDepartmentDto, UpdateEstablishmentDto, UpdatePositionDto,
} from './dto/org.dto.js';

type Kind = 'establishment' | 'department' | 'position';

// ========== Organisation : établissements, départements (hiérarchie), postes. Tout est filtré par entreprise ==========
@Injectable()
export class OrganizationService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private model(kind: Kind) {
    return kind === 'establishment' ? this.prisma.establishment : kind === 'department' ? this.prisma.department : this.prisma.position;
  }

  async list(kind: Kind, ctx: AuthContext, q: OrgListQuery) {
    const active = q.active === undefined ? undefined : q.active === 'true';
    const nameField = kind === 'position' ? 'title' : 'name';
    const where = {
      companyId: ctx.companyId!,
      ...(active === undefined ? {} : { isActive: active }),
      ...(q.search ? { [nameField]: { contains: q.search, mode: 'insensitive' } } : {}),
    };
    const m = this.model(kind) as unknown as { findMany: (a: object) => Promise<unknown[]>; count: (a: object) => Promise<number> };
    const [items, total] = await Promise.all([
      m.findMany({ where, orderBy: { [nameField]: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      m.count({ where }),
    ]);
    return paged(items, total, q, { search: q.search, active });
  }

  async createEstablishment(ctx: AuthContext, dto: CreateEstablishmentDto) {
    const row = await this.prisma.establishment.create({ data: { ...dto, companyId: ctx.companyId! } }).catch((e) => uniqueToConflict(e, 'DUPLICATE_CODE', 'Ce code existe déjà'));
    await this.log(ctx, 'organization.establishment.create', 'Establishment', row.id);
    return row;
  }

  async updateEstablishment(ctx: AuthContext, id: string, dto: UpdateEstablishmentDto) {
    await this.get('establishment', ctx, id);
    if (dto.isActive === false) await this.assertNoCurrentAssignments(ctx, { establishmentId: id });
    const row = await this.prisma.establishment.update({ where: { id }, data: dto });
    await this.log(ctx, 'organization.establishment.update', 'Establishment', id);
    return row;
  }

  async createDepartment(ctx: AuthContext, dto: CreateDepartmentDto) {
    if (dto.parentId) await this.get('department', ctx, dto.parentId);
    if (dto.managerEmployeeId) await this.assertEmployee(ctx, dto.managerEmployeeId);
    const row = await this.prisma.department.create({ data: { ...dto, companyId: ctx.companyId! } }).catch((e) => uniqueToConflict(e, 'DUPLICATE_CODE', 'Ce code existe déjà'));
    await this.log(ctx, 'organization.department.create', 'Department', row.id);
    return row;
  }

  async updateDepartment(ctx: AuthContext, id: string, dto: UpdateDepartmentDto) {
    await this.get('department', ctx, id);
    if (dto.parentId) {
      await this.get('department', ctx, dto.parentId);
      await this.assertNoCycle(ctx, id, dto.parentId);
    }
    if (dto.managerEmployeeId) await this.assertEmployee(ctx, dto.managerEmployeeId);
    if (dto.isActive === false) await this.assertNoCurrentAssignments(ctx, { departmentId: id });
    const row = await this.prisma.department.update({ where: { id }, data: dto });
    await this.log(ctx, 'organization.department.update', 'Department', id);
    return row;
  }

  async createPosition(ctx: AuthContext, dto: CreatePositionDto) {
    const row = await this.prisma.position.create({ data: { ...dto, companyId: ctx.companyId! } }).catch((e) => uniqueToConflict(e, 'DUPLICATE_TITLE', 'Ce poste existe déjà'));
    await this.log(ctx, 'organization.position.create', 'Position', row.id);
    return row;
  }

  async updatePosition(ctx: AuthContext, id: string, dto: UpdatePositionDto) {
    await this.get('position', ctx, id);
    if (dto.isActive === false) await this.assertNoCurrentAssignments(ctx, { positionId: id });
    const row = await this.prisma.position.update({ where: { id }, data: dto }).catch((e) => uniqueToConflict(e, 'DUPLICATE_TITLE', 'Ce poste existe déjà'));
    await this.log(ctx, 'organization.position.update', 'Position', id);
    return row;
  }

  // ========== Lecture scopée : une ressource d'une autre entreprise est introuvable ==========
  async get(kind: Kind, ctx: AuthContext, id: string) {
    const m = this.model(kind) as unknown as { findFirst: (a: object) => Promise<{ id: string } | null> };
    const row = await m.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!row) throw notFound();
    return row;
  }

  private async assertEmployee(ctx: AuthContext, id: string) {
    if (!(await this.prisma.employee.findFirst({ where: { id, companyId: ctx.companyId! }, select: { id: true } }))) throw notFound();
  }

  // ========== Interdit les cycles dans la hiérarchie des départements ==========
  private async assertNoCycle(ctx: AuthContext, id: string, parentId: string) {
    let cursor: string | null = parentId;
    for (let i = 0; i < 50 && cursor; i++) {
      if (cursor === id) throw conflict('DEPARTMENT_CYCLE', 'Un département ne peut pas être son propre ancêtre');
      const parent: { parentId: string | null } | null = await this.prisma.department.findFirst({ where: { id: cursor, companyId: ctx.companyId! }, select: { parentId: true } });
      cursor = parent?.parentId ?? null;
    }
  }

  // ========== Désactivation refusée tant que des employés actifs y sont affectés ==========
  private async assertNoCurrentAssignments(ctx: AuthContext, where: { establishmentId?: string; departmentId?: string; positionId?: string }) {
    const n = await this.prisma.employeeAssignment.count({
      where: { companyId: ctx.companyId!, effectiveTo: null, employee: { status: { not: 'EXITED' } }, ...where },
    });
    if (n > 0) throw conflict('IN_USE', `${n} employé(s) y sont encore affectés`);
  }

  private log(ctx: AuthContext, action: string, resourceType: string, resourceId: string) {
    return this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action, resourceType, resourceId });
  }
}
