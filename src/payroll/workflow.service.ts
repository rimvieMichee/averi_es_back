import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import type { AppEnv } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PayrollService } from './payroll.service.js';

type Tx = Prisma.TransactionClient;

// ========== Workflow : le gestionnaire soumet, un directeur DISTINCT approuve ou rejette, le comptable clôture ==========
@Injectable()
export class WorkflowService {
  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly notifications: NotificationsService,
    private readonly payroll: PayrollService, private readonly config: ConfigService<AppEnv, true>,
  ) {}

  // ========== Verrou de ligne sur la période : deux décisions simultanées ne peuvent pas se croiser ==========
  private async lock(tx: Tx, ctx: AuthContext, id: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM payroll_periods WHERE id = ${id}::uuid AND "companyId" = ${ctx.companyId}::uuid FOR UPDATE`;
    if (rows.length === 0) throw notFound();
    return tx.payrollPeriod.findUniqueOrThrow({ where: { id }, include: { ruleVersion: true } });
  }

  // ========== Tous ceux qui ont préparé cette période (calcul, saisie, soumission) ne peuvent pas l'approuver ==========
  private async preparers(tx: Tx, periodId: string, preparedById: string | null) {
    const logs = await tx.auditLog.findMany({
      where: { resourceType: 'PayrollPeriod', resourceId: periodId, action: { in: ['payroll.period.create', 'payroll.calculate', 'payroll.variables.set', 'payroll.submit'] } },
      select: { actorId: true },
    });
    const set = new Set(logs.map((l) => l.actorId).filter((x): x is string => !!x));
    if (preparedById) set.add(preparedById);
    return set;
  }

  async submit(ctx: AuthContext, id: string) {
    const period = await this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      if (p.status !== 'NEEDS_REVIEW') throw conflict('INVALID_TRANSITION', `Soumission impossible depuis l'état ${p.status} (calculez la période d'abord)`);
      const totals = await this.payroll.totals(ctx.companyId!, id);
      if (totals.headcount === 0) throw conflict('EMPTY_PERIOD', 'Aucune paie à soumettre');
      if (totals.blockingAnomalies > 0) throw conflict('BLOCKING_ANOMALIES', `${totals.blockingAnomalies} anomalie(s) bloquante(s) à corriger avant soumission`);
      return tx.payrollPeriod.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: new Date(), revision: { increment: 1 } } });
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.submit', resourceType: 'PayrollPeriod', resourceId: id });
    const approvers = (await this.notifications.usersWith(ctx.companyId!, 'payroll.approve')).filter((u) => u !== ctx.userId);
    await this.notifications.notify(ctx.companyId!, approvers, 'PAYROLL_TO_APPROVE', 'Paie à valider', `Période ${String(period.month).padStart(2, '0')}/${period.year} soumise`, `approve:${id}:${period.revision}`);
    return this.payroll.getPeriod(ctx, id);
  }

  async approve(ctx: AuthContext, id: string, dto: { comment?: string; exceptionReason?: string }) {
    await this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      if (p.status !== 'SUBMITTED') throw conflict('INVALID_TRANSITION', `Approbation impossible depuis l'état ${p.status}`);
      if (p.ruleVersion.isDemo && !this.config.get('ALLOW_DEMO_PAYROLL_RULES', { infer: true })) {
        throw conflict('DEMO_RULES_NOT_ALLOWED', 'Ce jeu de règles est une démonstration non validée : approbation interdite en production');
      }
      const preparers = await this.preparers(tx, id, p.preparedById);
      let exception = false;
      if (preparers.has(ctx.userId)) {
        // ========== Auto-approbation : refusée, sauf exception d'entreprise explicite, motivée et tracée ==========
        const settings = await tx.companySettings.findUnique({ where: { companyId: ctx.companyId! } });
        if (!settings?.allowSelfApprovalException || !dto.exceptionReason || dto.exceptionReason.length < 10) {
          await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.approve', resourceType: 'PayrollPeriod', resourceId: id, result: 'DENIED', metadata: { reason: 'self-approval' } });
          throw conflict('SELF_APPROVAL_FORBIDDEN', 'Vous avez préparé cette paie : un autre approbateur est requis');
        }
        exception = true;
      }
      await tx.payrollApproval.create({ data: { companyId: ctx.companyId!, periodId: id, approverId: ctx.userId, decision: 'APPROVED', comment: dto.comment ?? dto.exceptionReason, isSelfApprovalException: exception, decidedAt: new Date() } });
      // ========== Les montants sont verrouillés (triggers SQL) dès que les paies passent APPROVED ==========
      await tx.payroll.updateMany({ where: { companyId: ctx.companyId!, periodId: id, status: 'CALCULATED', netAmount: { equals: 0 } }, data: { status: 'PAID' } });
      await tx.payroll.updateMany({ where: { companyId: ctx.companyId!, periodId: id, status: 'CALCULATED' }, data: { status: 'APPROVED' } });
      await tx.payrollPeriod.update({ where: { id }, data: { status: 'APPROVED', approvedAt: new Date(), revision: { increment: 1 } } });
      await tx.auditLog.create({ data: { actorId: ctx.userId, companyId: ctx.companyId, action: exception ? 'payroll.approve.self_exception' : 'payroll.approve', resourceType: 'PayrollPeriod', resourceId: id, metadata: { exception } } });
    });
    return this.payroll.getPeriod(ctx, id);
  }

  async reject(ctx: AuthContext, id: string, comment: string) {
    if (!comment || comment.trim().length < 5) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Un motif de rejet (5 caractères minimum) est obligatoire' });
    const preparers = await this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      if (p.status !== 'SUBMITTED') throw conflict('INVALID_TRANSITION', `Rejet impossible depuis l'état ${p.status}`);
      const prep = await this.preparers(tx, id, p.preparedById);
      // ========== Le rejet n'est pas soumis à la règle d'auto-approbation mais reste tracé ==========
      await tx.payrollApproval.create({ data: { companyId: ctx.companyId!, periodId: id, approverId: ctx.userId, decision: 'REJECTED', comment, decidedAt: new Date() } });
      await tx.payrollPeriod.update({ where: { id }, data: { status: 'REJECTED', revision: { increment: 1 } } });
      await tx.auditLog.create({ data: { actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.reject', resourceType: 'PayrollPeriod', resourceId: id, metadata: { comment } } });
      return prep;
    });
    const rev = (await this.prisma.payrollPeriod.findUniqueOrThrow({ where: { id } })).revision;
    await this.notifications.notify(ctx.companyId!, [...preparers], 'PAYROLL_REJECTED', 'Paie rejetée', comment, `reject:${id}:${rev}`);
    return this.payroll.getPeriod(ctx, id);
  }

  // ========== Clôture : exige que toutes les paies soient soldées (règle à confirmer avec le propriétaire, annexe B) ==========
  async close(ctx: AuthContext, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      if (p.status !== 'APPROVED' && p.status !== 'PAYMENT_IN_PROGRESS') throw conflict('INVALID_TRANSITION', `Clôture impossible depuis l'état ${p.status}`);
      const unpaid = await tx.payroll.count({ where: { companyId: ctx.companyId!, periodId: id, status: { notIn: ['PAID', 'CANCELLED'] } } });
      if (unpaid > 0) throw conflict('UNPAID_PAYROLLS', `${unpaid} paie(s) non soldée(s) : clôture impossible`);
      await tx.payrollPeriod.update({ where: { id }, data: { status: 'CLOSED', closedAt: new Date(), revision: { increment: 1 } } });
      await tx.auditLog.create({ data: { actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.close', resourceType: 'PayrollPeriod', resourceId: id } });
    });
    return this.payroll.getPeriod(ctx, id);
  }

  async cancel(ctx: AuthContext, id: string, reason: string) {
    if (!reason || reason.length < 5) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Un motif est obligatoire' });
    await this.prisma.$transaction(async (tx) => {
      const p = await this.lock(tx, ctx, id);
      if (!['DRAFT', 'NEEDS_REVIEW', 'REJECTED'].includes(p.status)) throw conflict('INVALID_TRANSITION', `Annulation impossible depuis l'état ${p.status}`);
      await tx.payroll.updateMany({ where: { companyId: ctx.companyId!, periodId: id }, data: { status: 'CANCELLED' } });
      await tx.payrollPeriod.update({ where: { id }, data: { status: 'CANCELLED', revision: { increment: 1 } } });
      await tx.auditLog.create({ data: { actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.cancel', resourceType: 'PayrollPeriod', resourceId: id, metadata: { reason } } });
    });
    return this.payroll.getPeriod(ctx, id);
  }
}
