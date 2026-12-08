import { siteEmployee } from '../common/site.js';
import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { StorageService } from '../storage/storage.service.js';

type Tx = Prisma.TransactionClient;
export interface PaymentInput { method: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE'; paidAt?: string; reference?: string; note?: string; allocations: { payrollId: string; amount: string }[] }
const REF_REQUIRED = ['BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE'];

@Injectable()
export class PaymentsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly storage: StorageService) {}

  // ========== Somme des allocations CONFIRMÉES : seule source de vérité du montant payé ==========
  private async confirmedPaid(tx: Tx, companyId: string, payrollId: string) {
    const a = await tx.paymentAllocation.aggregate({ where: { companyId, payrollId, payment: { status: 'CONFIRMED' } }, _sum: { amount: true } });
    return a._sum.amount ?? new Prisma.Decimal(0);
  }

  private async lockPayrolls(tx: Tx, companyId: string, ids: string[]) {
    await tx.$queryRaw`SELECT id FROM payrolls WHERE id = ANY(${ids}::uuid[]) AND "companyId" = ${companyId}::uuid ORDER BY id FOR UPDATE`;
  }

  // ========== Paiement idempotent : la même clé ne crée jamais de doublon ==========
  async create(ctx: AuthContext, key: string, dto: PaymentInput) {
    const companyId = ctx.companyId!;
    if (REF_REQUIRED.includes(dto.method) && !dto.reference?.trim()) throw new BadRequestException({ code: 'REFERENCE_REQUIRED', message: 'Référence obligatoire pour ce mode de paiement' });
    if (new Set(dto.allocations.map((a) => a.payrollId)).size !== dto.allocations.length) throw conflict('DUPLICATE_ALLOCATION', 'Une paie ne peut figurer qu\'une fois par paiement');
    const total = dto.allocations.reduce((s, a) => s.plus(a.amount), new Prisma.Decimal(0));
    if (total.lte(0) || dto.allocations.some((a) => new Prisma.Decimal(a.amount).lte(0))) throw new BadRequestException({ code: 'BAD_AMOUNT', message: 'Montants strictement positifs requis' });

    const replay = await this.findByKey(companyId, key);
    if (replay) return this.checkReplay(replay, dto, total);

    try {
      const payment = await this.prisma.$transaction(async (tx) => {
        const ids = dto.allocations.map((a) => a.payrollId);
        await this.lockPayrolls(tx, companyId, ids);
        const payrolls = await tx.payroll.findMany({ where: { companyId, id: { in: ids } }, include: { period: true } });
        if (payrolls.length !== ids.length) throw notFound();
        for (const p of payrolls) {
          if (!['APPROVED', 'PARTIALLY_PAID'].includes(p.status) || !['APPROVED', 'PAYMENT_IN_PROGRESS'].includes(p.period.status)) {
            throw conflict('PAYROLL_NOT_PAYABLE', 'Paiement impossible : la paie doit être approuvée et non soldée');
          }
        }
        const created = await tx.payment.create({
          data: { companyId, amount: total, method: dto.method, reference: dto.reference?.trim(), status: 'CONFIRMED', paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date(), idempotencyKey: key, recordedById: ctx.userId, note: dto.note },
        });
        for (const a of dto.allocations) {
          const p = payrolls.find((x) => x.id === a.payrollId)!;
          // ========== Le solde restant est recalculé côté serveur, jamais fourni par le client ==========
          const paid = await this.confirmedPaid(tx, companyId, p.id);
          const remaining = p.netAmount.minus(paid);
          const amount = new Prisma.Decimal(a.amount);
          if (amount.gt(remaining)) throw conflict('AMOUNT_EXCEEDS_BALANCE', `Montant supérieur au solde restant (${remaining.toString()})`);
          await tx.paymentAllocation.create({ data: { companyId, paymentId: created.id, payrollId: p.id, amount } });
          const newPaid = paid.plus(amount);
          await tx.payroll.update({ where: { id: p.id }, data: { paidAmount: newPaid, status: newPaid.eq(p.netAmount) ? 'PAID' : 'PARTIALLY_PAID' } });
        }
        await tx.payrollPeriod.updateMany({ where: { id: { in: payrolls.map((p) => p.periodId) }, status: 'APPROVED' }, data: { status: 'PAYMENT_IN_PROGRESS' } });
        return created;
      });
      await this.audit.log({ actorId: ctx.userId, companyId, action: 'payment.create', resourceType: 'Payment', resourceId: payment.id, metadata: { amount: total.toString(), method: dto.method, allocations: dto.allocations.length } });
      return { ...(await this.view(payment.id)), replayed: false };
    } catch (e) {
      // ========== Course sur la clé d'idempotence : le perdant renvoie le paiement du gagnant ==========
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const again = await this.findByKey(companyId, key);
        if (again) return this.checkReplay(again, dto, total);
      }
      throw e;
    }
  }

  private findByKey(companyId: string, key: string) {
    return this.prisma.payment.findUnique({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: key } }, include: { allocations: true } });
  }

  private async checkReplay(existing: Awaited<ReturnType<PaymentsService['findByKey']>> & object, dto: PaymentInput, total: Prisma.Decimal) {
    const same = existing.amount.eq(total) && existing.method === dto.method && dto.allocations.every((a) => existing.allocations.some((x) => x.payrollId === a.payrollId && x.amount.eq(a.amount)));
    if (!same) throw conflict('IDEMPOTENCY_KEY_REUSED', 'Cette clé d\'idempotence a déjà servi pour un paiement différent');
    return { ...(await this.view(existing.id)), replayed: true };
  }

  // ========== Annulation : le paiement initial est conservé (REVERSED), une contre-passation est tracée, le solde est rétabli ==========
  async reverse(ctx: AuthContext, id: string, reason: string) {
    if (!reason || reason.trim().length < 5) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Un motif est obligatoire' });
    const companyId = ctx.companyId!;
    await this.prisma.$transaction(async (tx) => {
      const pay = await tx.payment.findFirst({ where: { id, companyId }, include: { allocations: { include: { payroll: { include: { period: true } } } } } });
      if (!pay) throw notFound();
      if (pay.status !== 'CONFIRMED') throw conflict('INVALID_STATE', 'Seul un paiement confirmé peut être annulé');
      if (pay.allocations.some((a) => a.payroll.period.status === 'CLOSED')) throw conflict('PERIOD_CLOSED', 'Période clôturée : annulation impossible');
      await this.lockPayrolls(tx, companyId, pay.allocations.map((a) => a.payrollId));
      await tx.payment.update({ where: { id }, data: { status: 'REVERSED' } });
      await tx.payment.create({ data: { companyId, amount: pay.amount, method: pay.method, reference: pay.reference, status: 'REVERSED', paidAt: new Date(), idempotencyKey: `reversal:${id}:${randomUUID()}`, recordedById: ctx.userId, reversedPaymentId: id, note: `Contre-passation : ${reason}` } });
      for (const a of pay.allocations) {
        const paid = await this.confirmedPaid(tx, companyId, a.payrollId);
        await tx.payroll.update({ where: { id: a.payrollId }, data: { paidAmount: paid, status: paid.isZero() ? 'APPROVED' : 'PARTIALLY_PAID' } });
      }
    });
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'payment.reverse', resourceType: 'Payment', resourceId: id, metadata: { reason } });
    return this.view(id);
  }

  async attachProof(ctx: AuthContext, id: string, file: { originalname: string; size: number; buffer: Buffer } | undefined) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Fichier requis (champ "file")' });
    const pay = await this.prisma.payment.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!pay) throw notFound();
    const { mime, safeName } = this.storage.validate(file);
    const key = `${ctx.companyId}/payment-proof/${randomUUID()}`;
    await this.storage.put(key, file.buffer, mime);
    const stored = await this.prisma.storedFile.create({ data: { companyId: ctx.companyId!, storageKey: key, originalName: safeName, mimeType: mime, sizeBytes: file.size, sha256: createHash('sha256').update(file.buffer).digest('hex'), category: 'OTHER', uploadedById: ctx.userId } });
    await this.prisma.payment.update({ where: { id }, data: { proofFileId: stored.id } });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payment.proof', resourceType: 'Payment', resourceId: id });
    return { ok: true };
  }

  async proofUrl(ctx: AuthContext, id: string) {
    const pay = await this.prisma.payment.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!pay?.proofFileId) throw notFound();
    const f = await this.prisma.storedFile.findFirstOrThrow({ where: { id: pay.proofFileId, companyId: ctx.companyId! } });
    return { url: await this.storage.signedUrl(f.storageKey, f.originalName, 60), expiresInSeconds: 60 };
  }

  async list(ctx: AuthContext, q: PageQuery & { status?: string; method?: string; periodId?: string; employeeId?: string }) {
    const where: Prisma.PaymentWhereInput = {
      ...(ctx.establishmentId ? { AND: [{ allocations: { some: { payroll: { employee: siteEmployee(ctx) } } } }] } : {}),
      companyId: ctx.companyId!, ...(q.status ? { status: q.status as never } : {}), ...(q.method ? { method: q.method as never } : {}),
      ...(q.periodId || q.employeeId ? { allocations: { some: { payroll: { ...(q.periodId ? { periodId: q.periodId } : {}), ...(q.employeeId ? { employeeId: q.employeeId } : {}) } } } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { allocations: { include: { payroll: { select: { employee: { select: { employeeNumber: true, firstName: true, lastName: true } }, period: { select: { year: true, month: true } } } } } } } }),
      this.prisma.payment.count({ where }),
    ]);
    return paged(rows, total, q, { status: q.status, method: q.method, periodId: q.periodId });
  }

  view(id: string) {
    return this.prisma.payment.findUniqueOrThrow({ where: { id }, include: { allocations: true } });
  }

  // ========== PA-07 : net dû, payé, restant par employé pour une période ==========
  async dues(ctx: AuthContext, periodId: string, q: PageQuery) {
    const period = await this.prisma.payrollPeriod.findFirst({ where: { id: periodId, companyId: ctx.companyId! } });
    if (!period) throw notFound();
    const where: Prisma.PayrollWhereInput = {
      companyId: ctx.companyId!, periodId, status: { in: ['APPROVED', 'PARTIALLY_PAID', 'PAID'] },
      ...(ctx.establishmentId ? { AND: [{ employee: siteEmployee(ctx) }] } : {}),
      ...(q.search ? { employee: { OR: [{ lastName: { contains: q.search, mode: 'insensitive' } }, { firstName: { contains: q.search, mode: 'insensitive' } }, { employeeNumber: { contains: q.search } }] } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.payroll.findMany({ where, orderBy: { employee: { lastName: 'asc' } }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { employee: { select: { employeeNumber: true, firstName: true, lastName: true } }, allocations: { where: { payment: { status: 'CONFIRMED' } }, select: { amount: true, payment: { select: { id: true, method: true, reference: true, paidAt: true } } } } } }),
      this.prisma.payroll.count({ where }),
    ]);
    const items = rows.map((r) => ({ payrollId: r.id, employee: r.employee, status: r.status, net: r.netAmount, paid: r.paidAmount, remaining: r.netAmount.minus(r.paidAmount), payments: r.allocations.map((a) => ({ paymentId: a.payment.id, amount: a.amount, method: a.payment.method, reference: a.payment.reference, paidAt: a.payment.paidAt })) }));
    return { period: { id: period.id, year: period.year, month: period.month, status: period.status }, ...paged(items, total, q, { search: q.search }) };
  }
}
