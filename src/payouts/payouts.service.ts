import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { paged } from '../common/pagination/page.js';
import { siteEmployee } from '../common/site.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import type { CreatePayoutDto, MarkPayoutDto, PayoutListQuery } from './payouts.dto.js';

const currentMonth = () => new Date().toISOString().slice(0, 7);
const EMP = { select: { employeeNumber: true, firstName: true, lastName: true } } as const;

@Injectable()
export class PayoutsService {
  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService,
    private readonly notifications: NotificationsService, private readonly realtime: RealtimeService,
  ) {}

  // ========== Employés actifs avec leur salaire de base en cours : point de départ de la liste ==========
  async candidates(ctx: AuthContext, month = currentMonth()) {
    const companyId = ctx.companyId!;
    const [employees, taken] = await Promise.all([
      this.prisma.employee.findMany({
        where: { companyId, status: 'ACTIVE', ...siteEmployee(ctx) },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        select: { id: true, employeeNumber: true, firstName: true, lastName: true, salaries: { where: { effectiveTo: null }, select: { baseSalary: true }, take: 1 } },
      }),
      this.prisma.payoutLine.findMany({ where: { companyId, list: { month, status: { not: 'REJECTED' } } }, select: { employeeId: true } }),
    ]);
    const listed = new Set(taken.map((t) => t.employeeId));
    return { month, items: employees.map((e) => ({ employeeId: e.id, employeeNumber: e.employeeNumber, name: `${e.firstName} ${e.lastName}`, baseSalary: e.salaries[0]?.baseSalary.toString() ?? null, alreadyListed: listed.has(e.id) })) };
  }

  async create(ctx: AuthContext, dto: CreatePayoutDto) {
    const companyId = ctx.companyId!;
    const ids = dto.lines.map((l) => l.employeeId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ code: 'DUPLICATE_EMPLOYEE', message: 'Un employé apparaît plusieurs fois dans la liste' });
    if (dto.lines.some((l) => Number(l.amount) <= 0)) throw new BadRequestException({ code: 'INVALID_AMOUNT', message: 'Chaque montant doit être supérieur à zéro' });
    const employees = await this.prisma.employee.findMany({
      where: { companyId, id: { in: ids }, status: 'ACTIVE' },
      select: { id: true, salaries: { where: { effectiveTo: null }, select: { baseSalary: true }, take: 1 } },
    });
    if (employees.length !== ids.length) throw new BadRequestException({ code: 'EMPLOYEE_INVALID', message: 'Certains employés sont introuvables ou inactifs' });
    const already = await this.prisma.payoutLine.count({ where: { companyId, employeeId: { in: ids }, list: { month: dto.month, status: { not: 'REJECTED' } } } });
    if (already) throw conflict('ALREADY_LISTED', `${already} employé(s) figurent déjà dans une liste de ce mois (en attente ou validée)`);
    const base = new Map(employees.map((e) => [e.id, e.salaries[0]?.baseSalary ?? new Prisma.Decimal(0)]));
    // ========== Le responsable qui envoie lui-même sa liste n'a personne à qui la faire valider ==========
    const selfValidated = ctx.permissions.includes('payouts.validate');
    const list = await this.prisma.$transaction(async (tx) => {
      const l = await tx.payoutList.create({
        data: {
          companyId, month: dto.month, note: dto.note?.trim() || null, submittedById: ctx.userId,
          ...(selfValidated ? { status: 'VALIDATED' as const, decidedById: ctx.userId, decidedAt: new Date() } : {}),
        },
      });
      await tx.payoutLine.createMany({ data: dto.lines.map((x) => ({ companyId, listId: l.id, employeeId: x.employeeId, baseSalary: base.get(x.employeeId)!, amount: new Prisma.Decimal(x.amount) })) });
      return l;
    });
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'payout.submit', resourceType: 'PayoutList', resourceId: list.id, metadata: { month: dto.month, lines: ids.length } });
    if (selfValidated) await this.notifyMarkers(companyId, list.id, dto.month);
    else {
      const validators = await this.notifications.usersWith(companyId, 'payouts.validate');
      await this.notifications.notify(companyId, validators, 'PAYOUT_TO_VALIDATE', 'Liste de paiement à valider', `Liste de ${dto.month} : ${ids.length} employé(s)`, `payout:${list.id}:submitted`);
    }
    this.realtime.toCompany(companyId);
    return { id: list.id, status: list.status };
  }

  private async notifyMarkers(companyId: string, listId: string, month: string) {
    const markers = await this.notifications.usersWith(companyId, 'payouts.mark');
    await this.notifications.notify(companyId, markers, 'PAYOUT_DECIDED', 'Liste de paiement validée', `Liste de ${month} : cochez les paiements reçus`, `payout:${listId}:validated`);
  }

  async list(ctx: AuthContext, q: PayoutListQuery) {
    const where: Prisma.PayoutListWhereInput = { companyId: ctx.companyId!, ...(q.status ? { status: q.status as never } : {}), ...(q.month ? { month: q.month } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.payoutList.findMany({ where, orderBy: [{ month: 'desc' }, { submittedAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { lines: { select: { amount: true, paidAt: true } } } }),
      this.prisma.payoutList.count({ where }),
    ]);
    const names = await this.userNames(rows.map((r) => r.submittedById));
    const items = rows.map(({ lines, ...r }) => ({
      ...r, submittedBy: names.get(r.submittedById) ?? '', count: lines.length, paidCount: lines.filter((l) => l.paidAt).length,
      total: lines.reduce((s, l) => s.plus(l.amount), new Prisma.Decimal(0)).toString(),
    }));
    return paged(items, total, q, { status: q.status, month: q.month });
  }

  async one(ctx: AuthContext, id: string) {
    const list = await this.prisma.payoutList.findFirst({
      where: { id, companyId: ctx.companyId! },
      include: { lines: { orderBy: { employee: { lastName: 'asc' } }, include: { employee: EMP } } },
    });
    if (!list) throw notFound();
    const names = await this.userNames([list.submittedById, list.decidedById, ...list.lines.map((l) => l.paidById)]);
    return {
      ...list, submittedBy: names.get(list.submittedById) ?? '', decidedBy: list.decidedById ? names.get(list.decidedById) ?? '' : null,
      lines: list.lines.map((l) => ({ id: l.id, employeeId: l.employeeId, employeeNumber: l.employee.employeeNumber, name: `${l.employee.firstName} ${l.employee.lastName}`, baseSalary: l.baseSalary.toString(), amount: l.amount.toString(), paidAt: l.paidAt, paidBy: l.paidById ? names.get(l.paidById) ?? '' : null })),
    };
  }

  private async userNames(ids: (string | null)[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: ids.filter((i): i is string => !!i) } }, select: { id: true, firstName: true, lastName: true } });
    return new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
  }

  // ========== Décision du responsable : une seule fois, uniquement sur une liste en attente ==========
  private async decide(ctx: AuthContext, id: string, status: 'VALIDATED' | 'REJECTED', reason?: string) {
    const companyId = ctx.companyId!;
    const r = await this.prisma.payoutList.updateMany({
      where: { id, companyId, status: 'PENDING_VALIDATION' },
      data: { status, decidedById: ctx.userId, decidedAt: new Date(), decisionNote: reason?.trim() || null },
    });
    if (r.count === 0) {
      if (!(await this.prisma.payoutList.findFirst({ where: { id, companyId }, select: { id: true } }))) throw notFound();
      throw conflict('PAYOUT_NOT_PENDING', 'Cette liste a déjà été traitée');
    }
    const list = await this.prisma.payoutList.findUniqueOrThrow({ where: { id } });
    await this.audit.log({ actorId: ctx.userId, companyId, action: status === 'VALIDATED' ? 'payout.validate' : 'payout.reject', resourceType: 'PayoutList', resourceId: id, metadata: { month: list.month } });
    if (status === 'VALIDATED') await this.notifyMarkers(companyId, id, list.month);
    await this.notifications.notify(companyId, [list.submittedById], 'PAYOUT_DECIDED', status === 'VALIDATED' ? 'Liste de paiement validée' : 'Liste de paiement rejetée', status === 'VALIDATED' ? `Votre liste de ${list.month} a été validée` : `Votre liste de ${list.month} a été rejetée : ${reason}`, `payout:${id}:decided`);
    this.realtime.toCompany(companyId);
    return { id, status };
  }
  validate(ctx: AuthContext, id: string) { return this.decide(ctx, id, 'VALIDATED'); }
  reject(ctx: AuthContext, id: string, reason: string) { return this.decide(ctx, id, 'REJECTED', reason); }

  // ========== La RH coche les paiements reçus (ou décoche) ; sans identifiants : toute la liste ==========
  async mark(ctx: AuthContext, id: string, dto: MarkPayoutDto) {
    const companyId = ctx.companyId!;
    const list = await this.prisma.payoutList.findFirst({ where: { id, companyId }, select: { status: true } });
    if (!list) throw notFound();
    if (list.status !== 'VALIDATED') throw conflict('PAYOUT_NOT_VALIDATED', 'Seule une liste validée peut être cochée');
    const r = await this.prisma.payoutLine.updateMany({
      where: { companyId, listId: id, ...(dto.lineIds ? { id: { in: dto.lineIds } } : {}) },
      data: dto.paid ? { paidAt: new Date(), paidById: ctx.userId } : { paidAt: null, paidById: null },
    });
    await this.audit.log({ actorId: ctx.userId, companyId, action: dto.paid ? 'payout.mark_paid' : 'payout.unmark', resourceType: 'PayoutList', resourceId: id, metadata: { lines: r.count } });
    this.realtime.toCompany(companyId);
    return { updated: r.count };
  }
}
