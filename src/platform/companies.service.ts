import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { PasswordService } from '../auth/password.service.js';
import { createTemporaryAccount } from '../common/provisioning.js';
import { paged } from '../common/pagination/page.js';
import { PERMISSIONS, SYSTEM_ROLES } from '../common/permissions.js';
import type { AppEnv } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { MailService } from '../notifications/mail.service.js';
import type { AdminInviteDto, CompanyListQuery, CompanyStatusDto, CreateCompanyDto, UpdateCompanyDto } from './dto/platform.dto.js';
import { SubscriptionsService } from './subscriptions.service.js';

const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Ressource introuvable' });
const INVITE_DAYS = 7;

// ========== Transitions autorisées du statut d'une entreprise (jamais de suppression de données) ==========
const TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['ACTIVE', 'ARCHIVED'],
  ACTIVE: ['SUSPENDED', 'ARCHIVED'],
  SUSPENDED: ['ACTIVE', 'ARCHIVED'],
  ARCHIVED: [],
};

@Injectable()
export class CompaniesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subs: SubscriptionsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly passwords: PasswordService,
  ) {}

  // ========== Catalogue de permissions garanti au démarrage (idempotent) ==========
  async ensurePermissionCatalog() {
    await this.prisma.permission.createMany({ data: Object.values(PERMISSIONS).map((code) => ({ code })), skipDuplicates: true });
  }

  // ========== Création du tenant : entreprise, paramètres, rôles, abonnement, facture, invitation de l'admin ==========
  async create(actor: AuthContext, dto: CreateCompanyDto) {
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : new Date();
    const invite = this.newInvitationToken();
    const passwordHash = dto.admin.temporaryPassword ? await this.passwords.hash(dto.admin.temporaryPassword) : null;
    let company;
    try {
      company = await this.prisma.$transaction(async (tx) => {
        const c = await tx.company.create({
          data: {
            name: dto.name, legalName: dto.legalName, sector: dto.sector, ifu: dto.ifu, cnssNumber: dto.cnssNumber, address: dto.address,
            contactEmail: dto.contactEmail, contactPhone: dto.contactPhone, status: 'ACTIVE', createdById: actor.userId,
            settings: { create: {} },
          },
        });
        await this.provisionRoles(tx, c.id);
        const { subscription, invoice } = await this.subs.createSubscriptionWithInvoice(tx, c.id, dto.planId, startsAt);
        if (passwordHash) await createTemporaryAccount(tx, { companyId: c.id, email: dto.admin.email, firstName: dto.admin.firstName, lastName: dto.admin.lastName, passwordHash, roleCodes: ['ADMIN'] });
        else await this.createInvitation(tx, c.id, dto.admin, invite.hash, actor.userId);
        return { ...c, subscriptionId: subscription.id, invoiceId: invoice.id, invoiceNumber: invoice.number };
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException({ code: 'DUPLICATE_COMPANY', message: 'Une entreprise avec cet IFU existe déjà' });
      }
      throw e;
    }
    if (!passwordHash) await this.sendInvitation(dto.admin.email, dto.name, invite.token);
    await this.audit.log({ actorId: actor.userId, companyId: company.id, action: 'platform.company.create', resourceType: 'Company', resourceId: company.id, metadata: { name: dto.name, planId: dto.planId } });
    return company;
  }

  // ========== Inviter (ou ré-inviter) un administrateur d'entreprise ==========
  async inviteAdmin(actor: AuthContext, companyId: string, dto: AdminInviteDto) {
    const company = await this.prisma.company.findUnique({ where: { id: companyId } });
    if (!company) throw notFound();
    if (company.status === 'ARCHIVED') throw new ConflictException({ code: 'COMPANY_ARCHIVED', message: 'Entreprise archivée' });
    if (dto.temporaryPassword) {
      const passwordHash = await this.passwords.hash(dto.temporaryPassword);
      await this.prisma.$transaction((tx) => createTemporaryAccount(tx, { companyId, email: dto.email, firstName: dto.firstName, lastName: dto.lastName, passwordHash, roleCodes: ['ADMIN'] }));
      await this.audit.log({ actorId: actor.userId, companyId, action: 'platform.company.create_admin', resourceType: 'Company', resourceId: companyId, metadata: { email: dto.email } });
      return { created: dto.email.toLowerCase() };
    }
    const invite = this.newInvitationToken();
    await this.prisma.$transaction(async (tx) => {
      // ========== Les invitations non utilisées pour le même e-mail sont invalidées ==========
      await tx.invitation.updateMany({ where: { companyId, email: dto.email.toLowerCase(), acceptedAt: null }, data: { expiresAt: new Date() } });
      await this.createInvitation(tx, companyId, dto, invite.hash, actor.userId);
    });
    await this.sendInvitation(dto.email, company.name, invite.token);
    await this.audit.log({ actorId: actor.userId, companyId, action: 'platform.company.invite_admin', resourceType: 'Company', resourceId: companyId, metadata: { email: dto.email } });
    return { invited: dto.email.toLowerCase() };
  }

  async list(q: CompanyListQuery) {
    const where: Prisma.CompanyWhereInput = {
      ...(q.status ? { status: q.status as never } : {}),
      ...(q.search ? { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { ifu: { contains: q.search, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.company.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: {
          id: true, name: true, ifu: true, status: true, createdAt: true,
          subscriptions: { where: { status: { in: ['ACTIVE', 'GRACE', 'PENDING'] } }, select: { status: true, startsAt: true, endsAt: true, plan: { select: { name: true } } }, orderBy: { startsAt: 'desc' }, take: 1 },
        },
      }),
      this.prisma.company.count({ where }),
    ]);
    const items = rows.map(({ subscriptions, ...c }) => ({ ...c, subscription: subscriptions[0] ?? null }));
    return paged(items, total, q, { status: q.status, search: q.search });
  }

  // ========== Détail : configuration et activité, jamais de données salariales des clients ==========
  async detail(id: string) {
    const c = await this.prisma.company.findUnique({
      where: { id },
      include: {
        settings: true,
        subscriptions: { include: { plan: { select: { code: true, name: true } } }, orderBy: { startsAt: 'desc' } },
        invoices: { orderBy: { createdAt: 'desc' }, take: 20 },
        _count: { select: { employees: true, memberships: true } },
      },
    });
    if (!c) throw notFound();
    const admins = await this.prisma.companyMembership.findMany({
      where: { companyId: id, roles: { some: { role: { code: 'ADMIN' } } } },
      select: { status: true, user: { select: { id: true, email: true, firstName: true, lastName: true, lastLoginAt: true } } },
    });
    const pendingInvites = await this.prisma.invitation.findMany({
      where: { companyId: id, acceptedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, expiresAt: true },
    });
    return { ...c, admins, pendingInvites };
  }

  async update(actor: AuthContext, id: string, dto: UpdateCompanyDto) {
    try {
      const c = await this.prisma.company.update({ where: { id }, data: dto });
      await this.audit.log({ actorId: actor.userId, companyId: id, action: 'platform.company.update', resourceType: 'Company', resourceId: id, metadata: { fields: Object.keys(dto) } });
      return c;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError) {
        if (e.code === 'P2025') throw notFound();
        if (e.code === 'P2002') throw new ConflictException({ code: 'DUPLICATE_COMPANY', message: 'Une entreprise avec cet IFU existe déjà' });
      }
      throw e;
    }
  }

  async setStatus(actor: AuthContext, id: string, dto: CompanyStatusDto) {
    const company = await this.prisma.company.findUnique({ where: { id } });
    if (!company) throw notFound();
    if (!TRANSITIONS[company.status].includes(dto.status)) {
      throw new ConflictException({ code: 'INVALID_TRANSITION', message: `Transition ${company.status} -> ${dto.status} interdite` });
    }
    if (dto.status !== 'ACTIVE' && !dto.reason) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Un motif est obligatoire' });
    const updated = await this.prisma.company.update({ where: { id }, data: { status: dto.status } });
    await this.audit.log({ actorId: actor.userId, companyId: id, action: `platform.company.${dto.status.toLowerCase()}`, resourceType: 'Company', resourceId: id, metadata: { from: company.status, reason: dto.reason } });
    return { id: updated.id, status: updated.status };
  }

  // ========== Rôles système copiés dans chaque nouvelle entreprise, avec leurs permissions par défaut ==========
  private async provisionRoles(tx: Prisma.TransactionClient, companyId: string) {
    const permissions = await tx.permission.findMany();
    for (const [code, def] of Object.entries(SYSTEM_ROLES)) {
      await tx.role.create({
        data: {
          companyId, code, name: def.name, isSystem: true,
          permissions: { create: permissions.filter((p) => def.permissions.includes(p.code as never)).map((p) => ({ permissionId: p.id })) },
        },
      });
    }
  }

  private newInvitationToken() {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: createHash('sha256').update(token).digest('hex') };
  }

  private createInvitation(tx: Prisma.TransactionClient, companyId: string, admin: AdminInviteDto, tokenHash: string, invitedById: string) {
    return tx.invitation.create({
      data: {
        companyId, email: admin.email.toLowerCase(), firstName: admin.firstName, lastName: admin.lastName, roleCodes: ['ADMIN'], tokenHash, invitedById,
        expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
      },
    });
  }

  private sendInvitation(email: string, companyName: string, token: string) {
    const origin = this.config.get('WEB_ORIGIN', { infer: true });
    return this.mail.send(email, `Invitation Averi : administrateur de ${companyName}`, `${origin}/accept-invitation?token=${token}\nCe lien expire dans ${INVITE_DAYS} jours.`);
  }
}
