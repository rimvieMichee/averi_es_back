import { siteEmployee } from '../common/site.js';
import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound, notLinked } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PayslipsService } from '../payslips/payslips.service.js';
import { StorageService } from '../storage/storage.service.js';

// ========== Seuls ces champs peuvent être modifiés via demande de correction ; jamais salaire, contrat, statut ==========
export const CORRECTABLE_FIELDS = ['phone', 'email', 'address', 'emergencyContact'] as const;

@Injectable()
export class MeService {
  constructor(private readonly prisma: PrismaService, private readonly payslips: PayslipsService, private readonly audit: AuditService, private readonly storage: StorageService, private readonly notifications: NotificationsService) {}

  // ========== L'employé est TOUJOURS déduit du jeton, jamais d'un paramètre client ==========
  private async employee(ctx: AuthContext) {
    const e = await this.prisma.employee.findFirst({ where: { companyId: ctx.companyId!, userId: ctx.userId } });
    if (!e) throw notLinked();
    return e;
  }

  async profile(ctx: AuthContext) {
    const e = await this.employee(ctx);
    const a = await this.prisma.employeeAssignment.findFirst({ where: { companyId: e.companyId, employeeId: e.id, effectiveTo: null }, include: { department: true, position: true, establishment: true } });
    return { id: e.id, employeeNumber: e.employeeNumber, firstName: e.firstName, lastName: e.lastName, email: e.email, phone: e.phone, address: e.address, emergencyContact: e.emergencyContact, hireDate: e.hireDate, status: e.status, department: a?.department.name ?? null, position: a?.position.title ?? null, establishment: a?.establishment.name ?? null };
  }

  async payslipList(ctx: AuthContext, q: PageQuery) {
    const e = await this.employee(ctx);
    const where = { companyId: e.companyId, publishedAt: { not: null }, supersededAt: null, payroll: { employeeId: e.id } };
    const [rows, total] = await Promise.all([
      this.prisma.payslip.findMany({ where, orderBy: { generatedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { payroll: { select: { netAmount: true, period: { select: { year: true, month: true } } } } } }),
      this.prisma.payslip.count({ where }),
    ]);
    return paged(rows.map(({ snapshot: _s, ...r }) => r), total, q, {});
  }

  payslipUrl(ctx: AuthContext, id: string) { return this.payslips.downloadUrl(ctx, id, { selfOnly: true }); }

  // ========== Paiements reçus : versements enregistrés sur une paie, et paiements cochés par la RH sur une liste validée ==========
  async payments(ctx: AuthContext, q: PageQuery) {
    const e = await this.employee(ctx);
    const [allocs, lines] = await Promise.all([
      this.prisma.paymentAllocation.findMany({ where: { companyId: e.companyId, payment: { status: 'CONFIRMED' }, payroll: { employeeId: e.id } }, orderBy: { payment: { paidAt: 'desc' } }, take: 300, select: { amount: true, payment: { select: { paidAt: true, method: true, reference: true } }, payroll: { select: { period: { select: { year: true, month: true } } } } } }),
      this.prisma.payoutLine.findMany({ where: { companyId: e.companyId, employeeId: e.id, paidAt: { not: null }, list: { status: 'VALIDATED' } }, orderBy: { paidAt: 'desc' }, take: 300, select: { amount: true, paidAt: true, list: { select: { month: true } } } }),
    ]);
    const all = [
      ...allocs,
      ...lines.map((l) => ({ amount: l.amount, payment: { paidAt: l.paidAt!, method: null, reference: null }, payroll: { period: { year: Number(l.list.month.slice(0, 4)), month: Number(l.list.month.slice(5)) } } })),
    ].sort((x, y) => y.payment.paidAt.getTime() - x.payment.paidAt.getTime());
    return paged(all.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), all.length, q, {});
  }

  // ========== Documents : uniquement ceux de l'employé marqués visibles ==========
  async documents(ctx: AuthContext, q: PageQuery) {
    const e = await this.employee(ctx);
    const where = { companyId: e.companyId, employeeId: e.id, isPublished: true, archivedAt: null };
    const [rows, total] = await Promise.all([
      this.prisma.employeeDocument.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: { id: true, title: true, category: true, createdAt: true } }),
      this.prisma.employeeDocument.count({ where }),
    ]);
    return paged(rows, total, q, {});
  }

  async documentUrl(ctx: AuthContext, id: string) {
    const e = await this.employee(ctx);
    const d = await this.prisma.employeeDocument.findFirst({ where: { id, companyId: e.companyId, employeeId: e.id, isPublished: true, archivedAt: null }, include: { file: true } });
    if (!d) throw notFound();
    await this.audit.log({ actorId: ctx.userId, companyId: e.companyId, action: 'document.download', resourceType: 'EmployeeDocument', resourceId: id, metadata: { self: true } });
    return { url: await this.storage.signedUrl(d.file.storageKey, d.file.originalName, 60), expiresInSeconds: 60 };
  }

  async home(ctx: AuthContext) {
    const e = await this.employee(ctx);
    const [latest, unread, pending] = await Promise.all([
      this.prisma.payslip.findFirst({ where: { companyId: e.companyId, publishedAt: { not: null }, supersededAt: null, payroll: { employeeId: e.id } }, orderBy: { generatedAt: 'desc' }, select: { id: true, number: true, publishedAt: true } }),
      this.prisma.notification.count({ where: { companyId: e.companyId, userId: ctx.userId, readAt: null } }),
      this.prisma.correctionRequest.count({ where: { companyId: e.companyId, employeeId: e.id, status: 'PENDING' } }),
    ]);
    return { firstName: e.firstName, latestPayslip: latest, unreadNotifications: unread, pendingCorrections: pending };
  }

  // ========== Demandes de correction : champ whitelisté, validation RH obligatoire ==========
  async requestCorrection(ctx: AuthContext, field: string, proposedValue: string, reason?: string) {
    if (!(CORRECTABLE_FIELDS as readonly string[]).includes(field)) throw new BadRequestException({ code: 'FIELD_NOT_CORRECTABLE', message: `Champ non modifiable. Autorisés : ${CORRECTABLE_FIELDS.join(', ')}` });
    const e = await this.employee(ctx);
    const r = await this.prisma.correctionRequest.create({ data: { companyId: e.companyId, employeeId: e.id, field, proposedValue, reason } });
    await this.audit.log({ actorId: ctx.userId, companyId: e.companyId, action: 'correction.request', resourceType: 'CorrectionRequest', resourceId: r.id, metadata: { field } });
    return r;
  }

  async myCorrections(ctx: AuthContext) {
    const e = await this.employee(ctx);
    return this.prisma.correctionRequest.findMany({ where: { companyId: e.companyId, employeeId: e.id }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  // ========== Côté RH ==========
  async listCorrections(ctx: AuthContext, q: PageQuery & { status?: string }) {
    const where = { companyId: ctx.companyId!, ...(ctx.establishmentId ? { AND: [{ employee: siteEmployee(ctx) }] } : {}), ...(q.status ? { status: q.status as never } : { status: 'PENDING' as const }) };
    const [rows, total] = await Promise.all([
      this.prisma.correctionRequest.findMany({ where, orderBy: { createdAt: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { employee: { select: { employeeNumber: true, firstName: true, lastName: true } } } }),
      this.prisma.correctionRequest.count({ where }),
    ]);
    return paged(rows, total, q, { status: q.status });
  }

  async decide(ctx: AuthContext, id: string, approve: boolean, note?: string) {
    if (!approve && (!note || note.trim().length < 3)) throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'Un motif est requis pour refuser' });
    const r = await this.prisma.$transaction(async (tx) => {
      const req = await tx.correctionRequest.findFirst({ where: { id, companyId: ctx.companyId! } });
      if (!req) throw notFound();
      if (req.status !== 'PENDING') throw conflict('ALREADY_DECIDED', 'Demande déjà traitée');
      if (approve) {
        if (!(CORRECTABLE_FIELDS as readonly string[]).includes(req.field)) throw conflict('FIELD_NOT_CORRECTABLE', 'Champ non modifiable');
        const value = req.field === 'emergencyContact' ? { raw: req.proposedValue } : req.proposedValue;
        await tx.employee.update({ where: { id: req.employeeId }, data: { [req.field]: value } as never });
        await tx.employeeHistory.create({ data: { companyId: req.companyId, employeeId: req.employeeId, eventType: 'UPDATED', payload: { field: req.field, via: 'correction-request' }, actorId: ctx.userId } });
      }
      return tx.correctionRequest.update({ where: { id }, data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: ctx.userId, decisionNote: note, decidedAt: new Date() } });
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: approve ? 'correction.approve' : 'correction.reject', resourceType: 'CorrectionRequest', resourceId: id });
    return r;
  }
}
