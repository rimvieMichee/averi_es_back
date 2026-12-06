import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { addDaysUTC, parseDay } from '../common/dates.js';
import { conflict, notFound, uniqueToConflict } from '../common/errors.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { setSalaryTx } from './salary.util.js';

@Injectable()
export class CompensationService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async employee(ctx: AuthContext, id: string) {
    const e = await this.prisma.employee.findFirst({ where: { id, companyId: ctx.companyId! }, select: { id: true, status: true } });
    if (!e) throw notFound();
    return e;
  }

  salaries(ctx: AuthContext, employeeId: string) {
    return this.employee(ctx, employeeId).then(() => this.prisma.salaryHistory.findMany({ where: { companyId: ctx.companyId!, employeeId }, orderBy: { effectiveFrom: 'desc' } }));
  }

  // ========== Nouvelle rémunération : nouvelle période d'effet, l'historique n'est jamais écrasé ==========
  async setSalary(ctx: AuthContext, employeeId: string, dto: { baseSalary: string; effectiveFrom: string; reason?: string }) {
    await this.employee(ctx, employeeId);
    const row = await this.prisma.$transaction(async (tx) => {
      const s = await setSalaryTx(tx, { companyId: ctx.companyId!, employeeId, baseSalary: dto.baseSalary, effectiveFrom: parseDay(dto.effectiveFrom, 'effectiveFrom'), actorId: ctx.userId, reason: dto.reason });
      // ========== L'historique RH ne contient PAS le montant : seule la compensation.read le voit ==========
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId, eventType: 'SALARY_CHANGED', payload: { effectiveFrom: dto.effectiveFrom }, actorId: ctx.userId } });
      return s;
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'compensation.salary.set', resourceType: 'SalaryHistory', resourceId: row.id, metadata: { employeeId, effectiveFrom: dto.effectiveFrom } });
    return row;
  }

  components(ctx: AuthContext) {
    return this.prisma.salaryComponent.findMany({ where: { companyId: ctx.companyId! }, orderBy: { code: 'asc' } });
  }

  async createComponent(ctx: AuthContext, dto: { code: string; label: string; type: string; nature: string; inGross?: boolean; taxable?: boolean; roundingMethod?: string }) {
    const row = await this.prisma.salaryComponent
      .create({ data: { companyId: ctx.companyId!, code: dto.code.toUpperCase(), label: dto.label, type: dto.type as never, nature: dto.nature as never, inGross: dto.inGross ?? true, taxable: dto.taxable ?? true, roundingMethod: dto.roundingMethod ?? 'HALF_UP' } })
      .catch((e) => uniqueToConflict(e, 'DUPLICATE_CODE', 'Ce code existe déjà'));
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'compensation.component.create', resourceType: 'SalaryComponent', resourceId: row.id });
    return row;
  }

  async updateComponent(ctx: AuthContext, id: string, dto: { label?: string; inGross?: boolean; taxable?: boolean; isActive?: boolean }) {
    if (!(await this.prisma.salaryComponent.findFirst({ where: { id, companyId: ctx.companyId! }, select: { id: true } }))) throw notFound();
    const row = await this.prisma.salaryComponent.update({ where: { id }, data: dto });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'compensation.component.update', resourceType: 'SalaryComponent', resourceId: id, metadata: { fields: Object.keys(dto) } });
    return row;
  }

  async employeeComponents(ctx: AuthContext, employeeId: string) {
    await this.employee(ctx, employeeId);
    return this.prisma.employeeSalaryComponent.findMany({ where: { companyId: ctx.companyId!, employeeId }, include: { component: { select: { code: true, label: true, type: true } } }, orderBy: { effectiveFrom: 'desc' } });
  }

  // ========== Élément fixe daté : clôture l'ancien segment du même composant la veille ==========
  async assignComponent(ctx: AuthContext, employeeId: string, dto: { componentId: string; amount: string; effectiveFrom: string }) {
    await this.employee(ctx, employeeId);
    const comp = await this.prisma.salaryComponent.findFirst({ where: { id: dto.componentId, companyId: ctx.companyId!, isActive: true } });
    if (!comp) throw notFound();
    if (comp.nature !== 'FIXED') throw conflict('NOT_FIXED', 'Seuls les éléments fixes sont attribués ici ; les variables se saisissent par période');
    const from = parseDay(dto.effectiveFrom, 'effectiveFrom');
    const row = await this.prisma.$transaction(async (tx) => {
      const open = await tx.employeeSalaryComponent.findFirst({ where: { companyId: ctx.companyId!, employeeId, componentId: comp.id, effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
      if (open) {
        if (from <= open.effectiveFrom) throw conflict('EFFECTIVE_DATE', 'La date d\'effet doit être postérieure à l\'attribution en cours');
        await tx.employeeSalaryComponent.update({ where: { id: open.id }, data: { effectiveTo: addDaysUTC(from, -1) } });
      }
      return tx.employeeSalaryComponent.create({ data: { companyId: ctx.companyId!, employeeId, componentId: comp.id, amount: new Prisma.Decimal(dto.amount), effectiveFrom: from, createdById: ctx.userId } });
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'compensation.component.assign', resourceType: 'EmployeeSalaryComponent', resourceId: row.id, metadata: { employeeId } });
    return row;
  }

  async endComponent(ctx: AuthContext, employeeId: string, rowId: string, effectiveTo: string) {
    await this.employee(ctx, employeeId);
    const row = await this.prisma.employeeSalaryComponent.findFirst({ where: { id: rowId, companyId: ctx.companyId!, employeeId } });
    if (!row) throw notFound();
    const to = parseDay(effectiveTo, 'effectiveTo');
    if (row.effectiveTo || to < row.effectiveFrom) throw conflict('EFFECTIVE_DATE', 'Date de fin invalide ou attribution déjà clôturée');
    await this.prisma.employeeSalaryComponent.update({ where: { id: rowId }, data: { effectiveTo: to } });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'compensation.component.end', resourceType: 'EmployeeSalaryComponent', resourceId: rowId });
    return { ok: true };
  }
}
