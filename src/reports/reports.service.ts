import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { addDaysUTC, today } from '../common/dates.js';
import { notFound } from '../common/errors.js';
import { PrismaService } from '../database/prisma.service.js';

// ========== Anti-injection de formules CSV : toute cellule débutant par = + - @ tab CR est préfixée ==========
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows: unknown[][]) => '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\n');

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  // ========== EN-01 : tableau de bord entreprise ==========
  async dashboard(ctx: AuthContext) {
    const companyId = ctx.companyId!;
    const in30 = addDaysUTC(today(), 30);
    const [byStatus, expiring, lastPeriod, pendingApprovals, pendingCorrections] = await Promise.all([
      this.prisma.employee.groupBy({ by: ['status'], where: { companyId }, _count: true }),
      this.prisma.employmentContract.count({ where: { companyId, status: 'ACTIVE', endDate: { gte: today(), lte: in30 } } }),
      this.prisma.payrollPeriod.findFirst({ where: { companyId }, orderBy: [{ year: 'desc' }, { month: 'desc' }] }),
      this.prisma.payrollPeriod.count({ where: { companyId, status: 'SUBMITTED' } }),
      this.prisma.correctionRequest.count({ where: { companyId, status: 'PENDING' } }),
    ]);
    const mass = lastPeriod ? await this.prisma.payroll.aggregate({ where: { companyId, periodId: lastPeriod.id, status: { not: 'CANCELLED' } }, _sum: { grossAmount: true, netAmount: true, paidAmount: true, employerCost: true }, _count: true }) : null;
    return {
      headcount: Object.fromEntries(byStatus.map((s) => [s.status, s._count])),
      contractsExpiringIn30Days: expiring, pendingApprovals, pendingCorrections,
      lastPeriod: lastPeriod ? { id: lastPeriod.id, year: lastPeriod.year, month: lastPeriod.month, status: lastPeriod.status, payrolls: mass?._count ?? 0, gross: mass?._sum.grossAmount ?? '0', net: mass?._sum.netAmount ?? '0', paid: mass?._sum.paidAmount ?? '0', employerCost: mass?._sum.employerCost ?? '0' } : null,
    };
  }

  async payrollMassByPeriod(ctx: AuthContext) {
    const periods = await this.prisma.payrollPeriod.findMany({ where: { companyId: ctx.companyId! }, orderBy: [{ year: 'desc' }, { month: 'desc' }], take: 12 });
    return Promise.all(periods.map(async (p) => {
      const a = await this.prisma.payroll.aggregate({ where: { companyId: ctx.companyId!, periodId: p.id, status: { not: 'CANCELLED' } }, _sum: { grossAmount: true, netAmount: true, employerCost: true }, _count: true });
      return { periodId: p.id, year: p.year, month: p.month, status: p.status, employees: a._count, gross: a._sum.grossAmount ?? '0', net: a._sum.netAmount ?? '0', employerCost: a._sum.employerCost ?? '0' };
    }));
  }

  async employeesCsv(ctx: AuthContext) {
    const rows = await this.prisma.employee.findMany({ where: { companyId: ctx.companyId! }, orderBy: { employeeNumber: 'asc' }, take: 10000 });
    return toCsv([['Matricule', 'Nom', 'Prénom', 'Statut', 'Date embauche'], ...rows.map((e) => [e.employeeNumber, e.lastName, e.firstName, e.status, e.hireDate.toISOString().slice(0, 10)])]);
  }

  async payrollCsv(ctx: AuthContext, periodId: string) {
    const period = await this.prisma.payrollPeriod.findFirst({ where: { id: periodId, companyId: ctx.companyId! } });
    if (!period) throw notFound();
    const rows = await this.prisma.payroll.findMany({ where: { companyId: ctx.companyId!, periodId }, include: { employee: true }, orderBy: { employee: { employeeNumber: 'asc' } } });
    return toCsv([['Matricule', 'Nom', 'Prénom', 'Brut', 'Retenues', 'Net', 'Payé', 'Reste', 'Statut'], ...rows.map((r) => [r.employee.employeeNumber, r.employee.lastName, r.employee.firstName, r.grossAmount.toString(), r.deductions.toString(), r.netAmount.toString(), r.paidAmount.toString(), r.netAmount.minus(r.paidAmount).toString(), r.status])]);
  }
}
