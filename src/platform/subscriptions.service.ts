import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { paged } from '../common/pagination/page.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';
import { addDays, addPeriod } from './billing.util.js';
import type { AssignPlanDto, InvoiceListQuery, RecordInvoicePaymentDto, SubscriptionListQuery } from './dto/platform.dto.js';

type Tx = Prisma.TransactionClient;
const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Ressource introuvable' });

@Injectable()
export class SubscriptionsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ========== Numéro de facture séquentiel : AV-AAAA-000001 ==========
  async nextInvoiceNumber(tx: Tx): Promise<string> {
    const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('invoice_number_seq') AS n`;
    return `AV-${new Date().getUTCFullYear()}-${String(rows[0].n).padStart(6, '0')}`;
  }

  // ========== Crée un abonnement PENDING et sa facture émise (utilisé à la création d'entreprise et au changement de forfait) ==========
  async createSubscriptionWithInvoice(tx: Tx, companyId: string, planId: string, startsAt: Date) {
    const plan = await tx.plan.findUnique({ where: { id: planId } });
    if (!plan || !plan.isActive) throw new NotFoundException({ code: 'PLAN_NOT_FOUND', message: 'Forfait introuvable ou inactif' });
    const subscription = await tx.subscription.create({
      data: {
        companyId, planId, billingPeriod: plan.billingPeriod, status: 'PENDING', startsAt,
        endsAt: addPeriod(startsAt, plan.billingPeriod), priceSnapshot: plan.price, currency: plan.currency,
      },
    });
    const invoice = await tx.subscriptionInvoice.create({
      data: {
        companyId, subscriptionId: subscription.id, number: await this.nextInvoiceNumber(tx), amount: plan.price,
        currency: plan.currency, status: 'ISSUED', issuedAt: new Date(), dueAt: startsAt,
      },
    });
    return { subscription, invoice };
  }

  // ========== Changement de forfait : prend effet à une date définie, l'ancien abonnement est conservé ==========
  async assignPlan(actor: AuthContext, companyId: string, dto: AssignPlanDto) {
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) throw notFound();
    const result = await this.prisma.$transaction(async (tx) => {
      const live = await tx.subscription.findFirst({ where: { companyId, status: { in: ['ACTIVE', 'GRACE'] } }, orderBy: { endsAt: 'desc' } });
      const startsAt = dto.startsAt ? new Date(dto.startsAt) : live ? live.endsAt : new Date();
      // ========== Un seul abonnement en attente à la fois : le précédent est annulé ==========
      await tx.subscription.updateMany({ where: { companyId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      const created = await this.createSubscriptionWithInvoice(tx, companyId, dto.planId, startsAt);
      await this.activateDue(tx, companyId);
      return created;
    });
    await this.audit.log({ actorId: actor.userId, companyId, action: 'platform.subscription.assign', resourceType: 'Subscription', resourceId: result.subscription.id, metadata: { planId: dto.planId, startsAt: result.subscription.startsAt } });
    return result;
  }

  // ========== Enregistre un règlement d'abonnement : idempotent, plafonné au montant dû ==========
  async recordPayment(actor: AuthContext, invoiceId: string, key: string, dto: RecordInvoicePaymentDto) {
    const idem = `${invoiceId}:${key}`;
    const existing = await this.prisma.subscriptionPayment.findUnique({ where: { idempotencyKey: idem } });
    if (existing) return existing;

    const payment = await this.prisma.$transaction(async (tx) => {
      // ========== Verrou de ligne : deux règlements simultanés ne peuvent pas dépasser le montant dû ==========
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM subscription_invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
      if (rows.length === 0) throw notFound();
      const invoice = await tx.subscriptionInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { payments: true } });
      if (invoice.status === 'VOID' || invoice.status === 'DRAFT') {
        throw new ConflictException({ code: 'INVOICE_NOT_PAYABLE', message: 'Facture non payable' });
      }
      const paid = invoice.payments.reduce((s, p) => s.plus(p.amount), new Prisma.Decimal(0));
      const remaining = invoice.amount.minus(paid);
      const amount = new Prisma.Decimal(dto.amount);
      if (amount.lte(0) || amount.gt(remaining)) {
        throw new ConflictException({ code: 'AMOUNT_EXCEEDS_BALANCE', message: `Montant invalide : solde restant ${remaining.toString()}` });
      }
      const created = await tx.subscriptionPayment.create({
        data: { invoiceId, amount, method: dto.method, reference: dto.reference, idempotencyKey: idem, paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date() },
      });
      if (amount.eq(remaining)) {
        await tx.subscriptionInvoice.update({ where: { id: invoiceId }, data: { status: 'PAID' } });
        await this.activateDue(tx, invoice.companyId);
      }
      return created;
    }).catch(async (e: unknown) => {
      // ========== Course sur la clé d'idempotence : on renvoie le règlement gagnant ==========
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const again = await this.prisma.subscriptionPayment.findUnique({ where: { idempotencyKey: idem } });
        if (again) return again;
      }
      throw e;
    });
    await this.audit.log({ actorId: actor.userId, action: 'platform.invoice.payment', resourceType: 'SubscriptionInvoice', resourceId: invoiceId, metadata: { amount: dto.amount, method: dto.method } });
    return payment;
  }

  // ========== Active les abonnements payés dont la date de début est atteinte ; expire l'ancien ==========
  async activateDue(tx: Tx, companyId: string, now = new Date()) {
    const due = await tx.subscription.findMany({
      where: { companyId, status: 'PENDING', startsAt: { lte: now }, invoices: { some: { status: 'PAID' } } },
      orderBy: { startsAt: 'asc' },
    });
    for (const sub of due) {
      await tx.subscription.updateMany({ where: { companyId, status: { in: ['ACTIVE', 'GRACE'] } }, data: { status: 'EXPIRED' } });
      await tx.subscription.update({ where: { id: sub.id }, data: { status: 'ACTIVE' } });
    }
  }

  // ========== Cycle de vie : ACTIVE -> GRACE -> EXPIRED (la suspension des écritures découle de l'absence d'abonnement vivant) ==========
  async sweep(now = new Date()) {
    const companies = await this.prisma.company.findMany({ select: { id: true, settings: { select: { graceDays: true } } } });
    let toGrace = 0, expired = 0, activated = 0;
    for (const c of companies) {
      const grace = c.settings?.graceDays ?? 15;
      await this.prisma.$transaction(async (tx) => {
        const before = await tx.subscription.count({ where: { companyId: c.id, status: 'PENDING' } });
        await this.activateDue(tx, c.id, now);
        activated += before - (await tx.subscription.count({ where: { companyId: c.id, status: 'PENDING' } }));
        const g = await tx.subscription.updateMany({ where: { companyId: c.id, status: 'ACTIVE', endsAt: { lt: now } }, data: { status: 'GRACE' } });
        toGrace += g.count;
        const e = await tx.subscription.updateMany({ where: { companyId: c.id, status: 'GRACE', endsAt: { lt: addDays(now, -grace) } }, data: { status: 'EXPIRED' } });
        expired += e.count;
      });
    }
    return { activated, toGrace, expired };
  }

  async list(q: SubscriptionListQuery) {
    const where: Prisma.SubscriptionWhereInput = {
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.search ? { company: { name: { contains: q.search, mode: 'insensitive' } } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.subscription.findMany({ where, include: { company: { select: { id: true, name: true } }, plan: { select: { code: true, name: true } } }, orderBy: { endsAt: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.subscription.count({ where }),
    ]);
    return paged(rows, total, q, { status: q.status, search: q.search });
  }

  async listInvoices(q: InvoiceListQuery) {
    const where: Prisma.SubscriptionInvoiceWhereInput = { ...(q.status ? { status: q.status as never } : {}), ...(q.companyId ? { companyId: q.companyId } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.subscriptionInvoice.findMany({ where, include: { company: { select: { id: true, name: true } }, payments: { select: { amount: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.subscriptionInvoice.count({ where }),
    ]);
    const items = rows.map(({ payments, ...inv }) => ({ ...inv, paidAmount: payments.reduce((s, p) => s.plus(p.amount), new Prisma.Decimal(0)) }));
    return paged(items, total, q, { status: q.status, companyId: q.companyId });
  }

  // ========== Abonnement courant d'une entreprise (côté entreprise) ==========
  async current(companyId: string) {
    const include = { plan: { select: { code: true, name: true, limits: true } } };
    // ========== L'abonnement vivant prime sur l'abonnement en attente ==========
    const sub =
      (await this.prisma.subscription.findFirst({ where: { companyId, status: { in: ['ACTIVE', 'GRACE'] } }, include })) ??
      (await this.prisma.subscription.findFirst({ where: { companyId, status: 'PENDING' }, include, orderBy: { startsAt: 'asc' } }));
    if (!sub) return { state: 'NONE', subscription: null };
    return { state: sub.status, subscription: sub };
  }
}
