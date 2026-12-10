import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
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
// ========== Rôle système → validation qu'il apporte ; les trois sont exigées ==========
export const CAPACITY_BY_ROLE: Record<string, 'COMPANY' | 'HR' | 'ACCOUNTING'> = { DIRECTOR: 'COMPANY', HR: 'HR', ACCOUNTANT: 'ACCOUNTING' };
const ROLE_BY_CAPACITY = { COMPANY: 'DIRECTOR', HR: 'HR', ACCOUNTING: 'ACCOUNTANT' } as const;
type Capacity = 'COMPANY' | 'HR' | 'ACCOUNTING';
const ALL: Capacity[] = ['COMPANY', 'HR', 'ACCOUNTING'];
const CAP_LABEL: Record<Capacity, string> = { COMPANY: 'Responsable entreprise', HR: 'Responsable RH', ACCOUNTING: 'Responsable comptable' };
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
    // ========== Le rôle de l'émetteur vaut validation de sa part ; les autres responsables doivent encore valider ==========
    const mine = this.capacities(ctx);
    const list = await this.prisma.$transaction(async (tx) => {
      const l = await tx.payoutList.create({
        data: {
          companyId, month: dto.month, note: dto.note?.trim() || null, submittedById: ctx.userId,
          ...(mine.length === ALL.length ? { status: 'VALIDATED' as const, decidedById: ctx.userId, decidedAt: new Date() } : {}),
        },
      });
      await tx.payoutLine.createMany({ data: dto.lines.map((x) => ({ companyId, listId: l.id, employeeId: x.employeeId, baseSalary: base.get(x.employeeId)!, amount: new Prisma.Decimal(x.amount) })) });
      if (mine.length) await tx.payoutApproval.createMany({ data: mine.map((capacity) => ({ companyId, listId: l.id, capacity, userId: ctx.userId })) });
      return l;
    });
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'payout.submit', resourceType: 'PayoutList', resourceId: list.id, metadata: { month: dto.month, lines: ids.length } });
    if (list.status === 'VALIDATED') await this.notifyMarkers(companyId, list.id, dto.month);
    else await this.askMissing(companyId, list.id, dto.month, ALL.filter((c) => !mine.includes(c)), ids.length);
    this.realtime.toCompany(companyId);
    return { id: list.id, status: list.status };
  }

  // ========== Validations que l'utilisateur peut apporter, d'après ses rôles ==========
  capacities(ctx: AuthContext): Capacity[] {
    if (!ctx.permissions.includes('payouts.validate')) return [];
    return [...new Set(ctx.roles.map((r) => CAPACITY_BY_ROLE[r]).filter((c): c is Capacity => !!c))];
  }

  private async usersWithRoles(companyId: string, roles: string[]) {
    const ms = await this.prisma.companyMembership.findMany({ where: { companyId, status: 'ACTIVE', roles: { some: { role: { code: { in: roles } } } } }, select: { userId: true } });
    return ms.map((m) => m.userId);
  }

  private async notifyMarkers(companyId: string, listId: string, month: string) {
    const markers = await this.notifications.usersWith(companyId, 'payouts.mark');
    await this.notifications.notify(companyId, markers, 'PAYOUT_DECIDED', 'Liste de paiement validée', `Liste de ${month} : cochez les paiements reçus`, `payout:${listId}:validated`);
  }

  // ========== Prévient les responsables dont la validation manque encore ==========
  private async askMissing(companyId: string, listId: string, month: string, missing: Capacity[], count: number) {
    if (!missing.length) return;
    const users = await this.usersWithRoles(companyId, missing.map((c) => ROLE_BY_CAPACITY[c]));
    await this.notifications.notify(companyId, users, 'PAYOUT_TO_VALIDATE', 'Liste de paiement à valider', `Liste de ${month} : ${count} employé(s)`, `payout:${listId}:ask:${missing.join('')}`);
  }

  // ========== Nombre de listes en attente où il manque une validation que cet utilisateur peut donner ==========
  async toValidateCount(ctx: AuthContext) {
    const mine = this.capacities(ctx);
    if (!mine.length) return 0;
    const lists = await this.prisma.payoutList.findMany({ where: { companyId: ctx.companyId!, status: 'PENDING_VALIDATION' }, select: { approvals: { select: { capacity: true } } } });
    return lists.filter((l) => mine.some((c) => !l.approvals.some((a) => a.capacity === c))).length;
  }

  async list(ctx: AuthContext, q: PayoutListQuery) {
    const where: Prisma.PayoutListWhereInput = { companyId: ctx.companyId!, ...(q.status ? { status: q.status as never } : {}), ...(q.month ? { month: q.month } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.payoutList.findMany({ where, orderBy: [{ month: 'desc' }, { submittedAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { lines: { select: { amount: true, paidAt: true } }, approvals: { select: { capacity: true } } } }),
      this.prisma.payoutList.count({ where }),
    ]);
    const names = await this.userNames(rows.map((r) => r.submittedById));
    const items = rows.map(({ lines, approvals, ...r }) => ({
      ...r, approvedCount: approvals.length, submittedBy: names.get(r.submittedById) ?? '', count: lines.length, paidCount: lines.filter((l) => l.paidAt).length,
      total: lines.reduce((s, l) => s.plus(l.amount), new Prisma.Decimal(0)).toString(),
    }));
    return paged(items, total, q, { status: q.status, month: q.month });
  }

  async one(ctx: AuthContext, id: string) {
    const list = await this.prisma.payoutList.findFirst({
      where: { id, companyId: ctx.companyId! },
      include: { lines: { orderBy: { employee: { lastName: 'asc' } }, include: { employee: EMP } }, approvals: true },
    });
    if (!list) throw notFound();
    const names = await this.userNames([list.submittedById, list.decidedById, ...list.lines.map((l) => l.paidById), ...list.approvals.map((a) => a.userId)]);
    const mine = this.capacities(ctx);
    return {
      ...list,
      // ========== Les trois validations exigées, avec qui a validé et quand ==========
      approvals: ALL.map((c) => { const a = list.approvals.find((x) => x.capacity === c); return { capacity: c, label: CAP_LABEL[c], by: a ? names.get(a.userId) ?? '' : null, at: a?.approvedAt ?? null }; }),
      canValidate: list.status === 'PENDING_VALIDATION' && mine.some((c) => !list.approvals.some((a) => a.capacity === c)),
      canReject: list.status === 'PENDING_VALIDATION' && mine.length > 0,
      submittedBy: names.get(list.submittedById) ?? '', decidedBy: list.decidedById ? names.get(list.decidedById) ?? '' : null,
      lines: list.lines.map((l) => ({ id: l.id, employeeId: l.employeeId, employeeNumber: l.employee.employeeNumber, name: `${l.employee.firstName} ${l.employee.lastName}`, baseSalary: l.baseSalary.toString(), amount: l.amount.toString(), paidAt: l.paidAt, paidBy: l.paidById ? names.get(l.paidById) ?? '' : null })),
    };
  }

  private async userNames(ids: (string | null)[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: ids.filter((i): i is string => !!i) } }, select: { id: true, firstName: true, lastName: true } });
    return new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
  }

  // ========== Validation : chaque responsable apporte la sienne ; la liste est validée quand les trois sont réunies ==========
  async validate(ctx: AuthContext, id: string) {
    const companyId = ctx.companyId!;
    const mine = this.capacities(ctx);
    if (!mine.length) throw new ForbiddenException({ code: 'NOT_AN_APPROVER', message: 'Seuls le responsable entreprise, le responsable RH et le responsable comptable valident une liste' });
    const list = await this.prisma.payoutList.findFirst({ where: { id, companyId }, include: { approvals: true } });
    if (!list) throw notFound();
    if (list.status !== 'PENDING_VALIDATION') throw conflict('PAYOUT_NOT_PENDING', 'Cette liste a déjà été traitée');
    const todo = mine.filter((c) => !list.approvals.some((a) => a.capacity === c));
    if (!todo.length) throw conflict('ALREADY_APPROVED', 'Vous avez déjà validé cette liste');
    await this.prisma.payoutApproval.createMany({ data: todo.map((capacity) => ({ companyId, listId: id, capacity, userId: ctx.userId })), skipDuplicates: true });
    const have = new Set([...list.approvals.map((a) => a.capacity), ...todo]);
    const missing = ALL.filter((c) => !have.has(c));
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'payout.validate', resourceType: 'PayoutList', resourceId: id, metadata: { month: list.month, as: todo.join(',') } });
    let status: 'PENDING_VALIDATION' | 'VALIDATED' = 'PENDING_VALIDATION';
    if (!missing.length) {
      const r = await this.prisma.payoutList.updateMany({ where: { id, companyId, status: 'PENDING_VALIDATION' }, data: { status: 'VALIDATED', decidedById: ctx.userId, decidedAt: new Date() } });
      if (r.count) {
        status = 'VALIDATED';
        await this.notifyMarkers(companyId, id, list.month);
        await this.notifications.notify(companyId, [list.submittedById], 'PAYOUT_DECIDED', 'Liste de paiement validée', `Votre liste de ${list.month} a reçu les trois validations`, `payout:${id}:decided`);
      }
    }
    this.realtime.toCompany(companyId);
    return { id, status, missing: missing.map((c) => CAP_LABEL[c]) };
  }

  // ========== Un seul refus suffit à rejeter la liste ==========
  async reject(ctx: AuthContext, id: string, reason: string) {
    const companyId = ctx.companyId!;
    if (!this.capacities(ctx).length) throw new ForbiddenException({ code: 'NOT_AN_APPROVER', message: 'Seuls les responsables peuvent rejeter une liste' });
    const r = await this.prisma.payoutList.updateMany({ where: { id, companyId, status: 'PENDING_VALIDATION' }, data: { status: 'REJECTED', decidedById: ctx.userId, decidedAt: new Date(), decisionNote: reason.trim() || null } });
    if (r.count === 0) {
      if (!(await this.prisma.payoutList.findFirst({ where: { id, companyId }, select: { id: true } }))) throw notFound();
      throw conflict('PAYOUT_NOT_PENDING', 'Cette liste a déjà été traitée');
    }
    const list = await this.prisma.payoutList.findUniqueOrThrow({ where: { id } });
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'payout.reject', resourceType: 'PayoutList', resourceId: id, metadata: { month: list.month } });
    await this.notifications.notify(companyId, [list.submittedById], 'PAYOUT_DECIDED', 'Liste de paiement rejetée', `Votre liste de ${list.month} a été rejetée : ${reason}`, `payout:${id}:decided`);
    this.realtime.toCompany(companyId);
    return { id, status: 'REJECTED' as const };
  }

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
