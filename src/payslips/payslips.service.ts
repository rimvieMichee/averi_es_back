import { siteEmployee } from '../common/site.js';
import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { StorageService } from '../storage/storage.service.js';
import { type PayslipSnapshot, renderPayslipPdf } from './payslip-pdf.js';

const LEGAL_NOTICE = 'Mention légale : [À COMPLÉTER PAR L\'ENTREPRISE ET SON CONSEIL - texte réglementaire non fourni par Averi]';

@Injectable()
export class PayslipsService {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService, private readonly notifications: NotificationsService) {}

  // ========== Génération : uniquement pour une paie APPROVED/PARTIALLY_PAID/PAID ; une nouvelle version remplace l'ancienne (conservée) ==========
  async generate(ctx: AuthContext, payrollId: string) {
    const companyId = ctx.companyId!;
    const payroll = await this.prisma.payroll.findFirst({
      where: { id: payrollId, companyId },
      include: { items: { orderBy: { sortOrder: 'asc' } }, period: { include: { ruleVersion: true } }, company: true, employee: { include: { assignments: { where: { effectiveTo: null }, take: 1, include: { department: true, position: true } } } } },
    });
    if (!payroll) throw notFound();
    if (!['APPROVED', 'PARTIALLY_PAID', 'PAID'].includes(payroll.status)) throw conflict('PAYROLL_NOT_APPROVED', 'Le bulletin ne peut être généré que pour une paie approuvée');
    const last = await this.prisma.payslip.findFirst({ where: { companyId, payrollId }, orderBy: { version: 'desc' } });
    const version = (last?.version ?? 0) + 1;
    const { period: per, employee: e, company: c } = payroll;
    const number = `BUL-${companyId.slice(0, 8).toUpperCase()}-${per.year}${String(per.month).padStart(2, '0')}-${e.employeeNumber}-V${version}`;
    const a = e.assignments[0];
    const snapshot: PayslipSnapshot = {
      number, version, generatedAt: new Date().toISOString(), payrollId, calculationVersion: payroll.calculationVersion,
      company: { name: c.name, legalName: c.legalName, ifu: c.ifu, cnssNumber: c.cnssNumber, address: c.address },
      employee: { employeeNumber: e.employeeNumber, firstName: e.firstName, lastName: e.lastName, cnssNumber: e.cnssNumber, hireDate: e.hireDate.toISOString().slice(0, 10), position: a?.position.title ?? null, department: a?.department.name ?? null },
      period: { year: per.year, month: per.month },
      items: payroll.items.map((i) => ({ code: i.componentCode, label: i.labelSnapshot, type: i.type, base: i.baseAmount.toString(), rate: i.rateSnapshot?.toString() ?? null, amount: i.amount.toString() })),
      totals: { gross: payroll.grossAmount.toString(), deductions: payroll.deductions.toString(), net: payroll.netAmount.toString(), employerCost: payroll.employerCost.toString() },
      ruleVersion: { code: per.ruleVersion.code, version: per.ruleVersion.version, isDemo: per.ruleVersion.isDemo, validatedBy: per.ruleVersion.validatedBy },
      legalNotice: LEGAL_NOTICE,
    };
    const pdf = await renderPayslipPdf(snapshot);
    const key = `${companyId}/payslip/${randomUUID()}`;
    await this.storage.put(key, pdf, 'application/pdf');
    const created = await this.prisma.$transaction(async (tx) => {
      const file = await tx.storedFile.create({ data: { companyId, storageKey: key, originalName: `${number}.pdf`, mimeType: 'application/pdf', sizeBytes: pdf.length, sha256: createHash('sha256').update(pdf).digest('hex'), category: 'PAYSLIP', uploadedById: ctx.userId } });
      if (last) await tx.payslip.update({ where: { id: last.id }, data: { supersededAt: new Date() } });
      return tx.payslip.create({ data: { companyId, payrollId, number, version, fileId: file.id, snapshot: snapshot as never } });
    });
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'payslip.generate', resourceType: 'Payslip', resourceId: created.id, metadata: { number, version } });
    return this.strip(created);
  }

  // ========== Publication : rend le bulletin visible à l'employé et le notifie ==========
  async publish(ctx: AuthContext, id: string) {
    const ps = await this.prisma.payslip.findFirst({ where: { id, companyId: ctx.companyId! }, include: { payroll: { include: { employee: true } } } });
    if (!ps) throw notFound();
    if (ps.supersededAt) throw conflict('PAYSLIP_SUPERSEDED', 'Version remplacée : publiez la version courante');
    if (ps.publishedAt) return this.strip(ps);
    const up = await this.prisma.payslip.update({ where: { id }, data: { publishedAt: new Date() } });
    if (ps.payroll.employee.userId) await this.notifications.notify(ctx.companyId!, [ps.payroll.employee.userId], 'PAYSLIP_AVAILABLE', 'Votre bulletin de paie est disponible', ps.number, `payslip:${id}`);
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payslip.publish', resourceType: 'Payslip', resourceId: id });
    return this.strip(up);
  }

  async list(ctx: AuthContext, q: PageQuery & { periodId?: string; employeeId?: string }) {
    const where = { companyId: ctx.companyId!, ...(ctx.establishmentId ? { AND: [{ payroll: { employee: siteEmployee(ctx) } }] } : {}), ...(q.employeeId ? { payroll: { employeeId: q.employeeId } } : {}), ...(q.periodId ? { payroll: { periodId: q.periodId } } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.payslip.findMany({ where, orderBy: { generatedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.payslip.count({ where }),
    ]);
    return paged(rows.map((r) => this.strip(r)), total, q, {});
  }

  // ========== Téléchargement audité : URL signée courte durée, accès contrôlé par l'appelant ==========
  async downloadUrl(ctx: AuthContext, id: string, opts: { selfOnly: boolean }) {
    const ps = await this.prisma.payslip.findFirst({
      where: { id, companyId: ctx.companyId!, ...(opts.selfOnly ? { publishedAt: { not: null }, payroll: { employee: { userId: ctx.userId } } } : {}) },
      include: { file: true },
    });
    if (!ps) throw notFound();
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payslip.download', resourceType: 'Payslip', resourceId: id, metadata: { self: opts.selfOnly } });
    return { url: await this.storage.signedUrl(ps.file.storageKey, ps.file.originalName, 60), expiresInSeconds: 60 };
  }

  strip<T extends { snapshot?: unknown }>(p: T) {
    const { snapshot: _s, ...rest } = p;
    return rest;
  }
}
