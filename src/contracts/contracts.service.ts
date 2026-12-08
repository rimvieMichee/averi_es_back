import { siteEmployee } from '../common/site.js';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { addDaysUTC, parseDay, today } from '../common/dates.js';
import { conflict, notFound } from '../common/errors.js';
import { paged } from '../common/pagination/page.js';
import { PERMISSIONS } from '../common/permissions.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { ContractListQuery, CreateContractDto, RenewContractDto, TerminateContractDto, UpdateContractDto } from './dto/contract.dto.js';

@Injectable()
export class ContractsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ========== Création dans une transaction : dates cohérentes, un seul contrat ACTIF à la fois par employé ==========
  async createTx(tx: Prisma.TransactionClient, ctx: AuthContext, employeeId: string, dto: CreateContractDto, previousContractId?: string) {
    const startDate = parseDay(dto.startDate, 'startDate');
    const endDate = dto.endDate ? parseDay(dto.endDate, 'endDate') : null;
    const trialEndDate = dto.trialEndDate ? parseDay(dto.trialEndDate, 'trialEndDate') : null;
    if (endDate && endDate < startDate) throw conflict('CONTRACT_DATES', 'La date de fin précède la date de début');
    if (trialEndDate && trialEndDate < startDate) throw conflict('CONTRACT_DATES', 'La fin de période d\'essai précède le début');
    if (dto.contractualSalary && !ctx.permissions.includes(PERMISSIONS.COMPENSATION_MANAGE)) {
      throw new ForbiddenException({ code: 'SALARY_FIELD_PROTECTED', message: 'La rémunération contractuelle exige la permission compensation.manage' });
    }
    const status = dto.status ?? 'ACTIVE';
    if (status === 'ACTIVE') {
      const overlapping = await tx.employmentContract.findFirst({
        where: {
          companyId: ctx.companyId!, employeeId, status: 'ACTIVE', id: previousContractId ? { not: previousContractId } : undefined,
          OR: [{ endDate: null }, { endDate: { gte: startDate } }],
          ...(endDate ? { startDate: { lte: endDate } } : {}),
        },
      });
      if (overlapping) throw conflict('CONTRACT_OVERLAP', 'Un contrat actif couvre déjà cette période');
    }
    return tx.employmentContract.create({
      data: {
        companyId: ctx.companyId!, employeeId, contractType: dto.contractType.toUpperCase(), startDate, endDate, trialEndDate, jobTitle: dto.jobTitle,
        contractualSalary: dto.contractualSalary ? new Prisma.Decimal(dto.contractualSalary) : null, status, previousContractId, createdById: ctx.userId,
      },
    });
  }

  async create(ctx: AuthContext, employeeId: string, dto: CreateContractDto) {
    await this.assertEmployee(ctx, employeeId);
    const c = await this.prisma.$transaction(async (tx) => {
      const created = await this.createTx(tx, ctx, employeeId, dto);
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId, eventType: 'CONTRACT_CREATED', payload: { contractId: created.id, type: created.contractType }, actorId: ctx.userId } });
      return created;
    });
    await this.log(ctx, 'contract.create', c.id);
    return this.view(c, ctx);
  }

  // ========== Renouvellement : nouveau contrat chaîné ; l'ancien est clôturé (EXPIRED), jamais modifié ni supprimé ==========
  async renew(ctx: AuthContext, id: string, dto: RenewContractDto) {
    const prev = await this.find(ctx, id);
    if (prev.status !== 'ACTIVE' && prev.status !== 'EXPIRED') throw conflict('INVALID_STATE', 'Seul un contrat actif ou expiré peut être renouvelé');
    const startDate = parseDay(dto.startDate, 'startDate');
    if (startDate <= prev.startDate) throw conflict('CONTRACT_DATES', 'Le renouvellement doit commencer après le contrat précédent');
    const created = await this.prisma.$transaction(async (tx) => {
      const prevEnd = addDaysUTC(startDate, -1);
      await tx.employmentContract.update({
        where: { id: prev.id },
        data: { status: 'EXPIRED', endDate: prev.endDate && prev.endDate < prevEnd ? prev.endDate : prevEnd },
      });
      const next = await this.createTx(tx, ctx, prev.employeeId, {
        contractType: dto.contractType ?? prev.contractType, startDate: dto.startDate, endDate: dto.endDate, jobTitle: dto.jobTitle ?? prev.jobTitle ?? undefined, status: 'ACTIVE',
      }, prev.id);
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId: prev.employeeId, eventType: 'CONTRACT_RENEWED', payload: { from: prev.id, to: next.id }, actorId: ctx.userId } });
      return next;
    });
    await this.log(ctx, 'contract.renew', created.id, { previous: prev.id });
    return this.view(created, ctx);
  }

  async terminate(ctx: AuthContext, id: string, dto: TerminateContractDto) {
    const c = await this.find(ctx, id);
    if (c.status !== 'ACTIVE') throw conflict('INVALID_STATE', 'Seul un contrat actif peut être résilié');
    const endDate = parseDay(dto.endDate, 'endDate');
    if (endDate < c.startDate) throw conflict('CONTRACT_DATES', 'La date de fin précède le début');
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.employmentContract.update({ where: { id }, data: { status: 'TERMINATED', endDate } });
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId: c.employeeId, eventType: 'CONTRACT_TERMINATED', payload: { contractId: id, reason: dto.reason }, actorId: ctx.userId } });
      return u;
    });
    await this.log(ctx, 'contract.terminate', id);
    return this.view(updated, ctx);
  }

  // ========== Modification : brouillon librement ; contrat actif limité à fin, essai et intitulé ==========
  async update(ctx: AuthContext, id: string, dto: UpdateContractDto) {
    const c = await this.find(ctx, id);
    if (c.status === 'EXPIRED' || c.status === 'TERMINATED') throw conflict('CONTRACT_LOCKED', 'Un contrat expiré ou résilié ne se modifie pas');
    if (c.status === 'ACTIVE' && dto.contractType) throw conflict('CONTRACT_LOCKED', 'Le type d\'un contrat actif ne se modifie pas : utilisez un avenant (renouvellement)');
    const endDate = dto.endDate ? parseDay(dto.endDate, 'endDate') : undefined;
    if (endDate && endDate < c.startDate) throw conflict('CONTRACT_DATES', 'La date de fin précède le début');
    const u = await this.prisma.employmentContract.update({
      where: { id },
      data: { contractType: dto.contractType?.toUpperCase(), endDate, trialEndDate: dto.trialEndDate ? parseDay(dto.trialEndDate) : undefined, jobTitle: dto.jobTitle },
    });
    await this.log(ctx, 'contract.update', id, { fields: Object.keys(dto) });
    return this.view(u, ctx);
  }

  async activate(ctx: AuthContext, id: string) {
    const c = await this.find(ctx, id);
    if (c.status !== 'DRAFT') throw conflict('INVALID_STATE', 'Seul un brouillon peut être activé');
    const u = await this.prisma.$transaction(async (tx) => {
      const clash = await tx.employmentContract.findFirst({ where: { companyId: ctx.companyId!, employeeId: c.employeeId, status: 'ACTIVE', id: { not: id }, OR: [{ endDate: null }, { endDate: { gte: c.startDate } }], ...(c.endDate ? { startDate: { lte: c.endDate } } : {}) } });
      if (clash) throw conflict('CONTRACT_OVERLAP', 'Un contrat actif couvre déjà cette période');
      return tx.employmentContract.update({ where: { id }, data: { status: 'ACTIVE' } });
    });
    await this.log(ctx, 'contract.activate', id);
    return this.view(u, ctx);
  }

  async list(ctx: AuthContext, q: ContractListQuery) {
    const t = today();
    const where: Prisma.EmploymentContractWhereInput = {
      companyId: ctx.companyId!,
      ...(ctx.establishmentId ? { AND: [{ employee: siteEmployee(ctx) }] } : {}),
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.contractType ? { contractType: q.contractType.toUpperCase() } : {}),
      ...(q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.expiringInDays ? { status: 'ACTIVE' as const, endDate: { gte: t, lte: addDaysUTC(t, q.expiringInDays) } } : {}),
      ...(q.search ? { employee: { OR: [{ lastName: { contains: q.search, mode: 'insensitive' } }, { firstName: { contains: q.search, mode: 'insensitive' } }, { employeeNumber: { contains: q.search } }] } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.employmentContract.findMany({ where, include: { employee: { select: { id: true, employeeNumber: true, firstName: true, lastName: true } } }, orderBy: [{ endDate: { sort: 'asc', nulls: 'last' } }, { startDate: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.employmentContract.count({ where }),
    ]);
    return paged(rows.map((r) => this.view(r, ctx)), total, q, { status: q.status, contractType: q.contractType, expiringInDays: q.expiringInDays });
  }

  async get(ctx: AuthContext, id: string) {
    return this.view(await this.find(ctx, id), ctx);
  }

  async forEmployee(ctx: AuthContext, employeeId: string) {
    await this.assertEmployee(ctx, employeeId);
    const rows = await this.prisma.employmentContract.findMany({ where: { companyId: ctx.companyId!, employeeId }, orderBy: { startDate: 'desc' } });
    return rows.map((r) => this.view(r, ctx));
  }

  // ========== Un contrat dont la date de fin est passée n'est JAMAIS actif, même avant l'exécution du job ==========
  effectiveStatus(c: { status: string; endDate: Date | null }): string {
    return c.status === 'ACTIVE' && c.endDate && c.endDate < today() ? 'EXPIRED' : c.status;
  }

  // ========== Marque EXPIRED les contrats échus (job quotidien) ==========
  async expireDue(now = today()) {
    const r = await this.prisma.employmentContract.updateMany({ where: { status: 'ACTIVE', endDate: { lt: now } }, data: { status: 'EXPIRED' } });
    return r.count;
  }

  // ========== Projection : la rémunération contractuelle n'est visible qu'avec compensation.read ==========
  private view<T extends { status: string; endDate: Date | null; contractualSalary: Prisma.Decimal | null }>(c: T, ctx: AuthContext) {
    const canSeeSalary = ctx.permissions.includes(PERMISSIONS.COMPENSATION_READ) || ctx.permissions.includes(PERMISSIONS.COMPENSATION_MANAGE);
    const { contractualSalary, ...rest } = c;
    return { ...rest, effectiveStatus: this.effectiveStatus(c), ...(canSeeSalary ? { contractualSalary } : {}) };
  }

  private async find(ctx: AuthContext, id: string) {
    const c = await this.prisma.employmentContract.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!c) throw notFound();
    return c;
  }

  private async assertEmployee(ctx: AuthContext, id: string) {
    if (!(await this.prisma.employee.findFirst({ where: { id, companyId: ctx.companyId! }, select: { id: true } }))) throw notFound();
  }

  private log(ctx: AuthContext, action: string, id: string, metadata: Record<string, unknown> = {}) {
    return this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action, resourceType: 'EmploymentContract', resourceId: id, metadata });
  }
}
