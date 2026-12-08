import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PERMISSIONS, PermissionCode } from '../common/permissions.js';
import type { AppEnv } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { MailService } from '../notifications/mail.service.js';
import { PasswordService } from '../auth/password.service.js';
import { createTemporaryAccount } from '../common/provisioning.js';

// ========== Séparation des tâches : ces permissions ne peuvent pas cohabiter dans un même rôle ==========
const INCOMPATIBLE: [PermissionCode, PermissionCode][] = [
  [PERMISSIONS.PAYROLL_APPROVE, PERMISSIONS.PAYROLL_CALCULATE],
  [PERMISSIONS.PAYROLL_APPROVE, PERMISSIONS.PAYROLL_SUBMIT],
  [PERMISSIONS.PAYROLL_APPROVE, PERMISSIONS.PAYMENTS_CREATE],
];

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService,
    private readonly config: ConfigService<AppEnv, true>, private readonly passwords: PasswordService,
  ) {}

  async list(ctx: AuthContext, q: PageQuery) {
    const where = {
      companyId: ctx.companyId!,
      ...(q.search ? { user: { OR: [{ email: { contains: q.search, mode: 'insensitive' as const } }, { lastName: { contains: q.search, mode: 'insensitive' as const } }] } } : {}),
    };
    const [rows, total, invitations] = await Promise.all([
      this.prisma.companyMembership.findMany({
        where, orderBy: { createdAt: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: { id: true, status: true, createdAt: true, user: { select: { id: true, email: true, firstName: true, lastName: true, lastLoginAt: true } }, roles: { select: { role: { select: { id: true, code: true, name: true } } } } },
      }),
      this.prisma.companyMembership.count({ where }),
      this.prisma.invitation.findMany({ where: { companyId: ctx.companyId!, acceptedAt: null, expiresAt: { gt: new Date() } }, select: { id: true, email: true, roleCodes: true, expiresAt: true } }),
    ]);
    const items = rows.map((m) => ({ membershipId: m.id, status: m.status, createdAt: m.createdAt, ...m.user, roles: m.roles.map((r) => r.role) }));
    return { ...paged(items, total, q, { search: q.search }), pendingInvitations: invitations };
  }

  async invite(ctx: AuthContext, dto: { email: string; firstName: string; lastName: string; roleCodes: string[]; temporaryPassword?: string }) {
    const roles = await this.prisma.role.findMany({ where: { companyId: ctx.companyId!, code: { in: dto.roleCodes } } });
    if (roles.length !== new Set(dto.roleCodes).size) throw notFound();
    const email = dto.email.toLowerCase();
    const existing = await this.prisma.companyMembership.findFirst({ where: { companyId: ctx.companyId!, user: { email }, status: { in: ['ACTIVE', 'INVITED'] } } });
    if (existing) throw conflict('ALREADY_MEMBER', 'Cet utilisateur appartient déjà à l\'entreprise');
    if (dto.temporaryPassword) {
      const passwordHash = await this.passwords.hash(dto.temporaryPassword);
      const companyId = ctx.companyId!;
      const user = await this.prisma.$transaction(async (tx) => {
        const created = await createTemporaryAccount(tx, { companyId, email, firstName: dto.firstName, lastName: dto.lastName, passwordHash, roleCodes: dto.roleCodes });
        // ========== Rôle Employé : rattache la fiche de même adresse, seulement s'il n'y en a qu'une et qu'elle est libre ==========
        if (dto.roleCodes.includes('EMPLOYEE')) {
          const files = await tx.employee.findMany({ where: { companyId, email: { equals: email, mode: 'insensitive' } }, select: { id: true, userId: true }, take: 2 });
          if (files.length === 1 && !files[0].userId) await tx.employee.update({ where: { id: files[0].id }, data: { userId: created.id } });
        }
        return created;
      });
      await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'user.create', resourceType: 'User', resourceId: user.id, metadata: { email, roles: dto.roleCodes } });
      return { created: email };
    }
    const token = randomBytes(32).toString('base64url');
    await this.prisma.$transaction(async (tx) => {
      await tx.invitation.updateMany({ where: { companyId: ctx.companyId!, email, acceptedAt: null }, data: { expiresAt: new Date() } });
      await tx.invitation.create({
        data: { companyId: ctx.companyId!, email, firstName: dto.firstName, lastName: dto.lastName, roleCodes: dto.roleCodes, tokenHash: createHash('sha256').update(token).digest('hex'), invitedById: ctx.userId, expiresAt: new Date(Date.now() + 7 * 86_400_000) },
      });
    });
    await this.mail.send(email, 'Invitation Averi', `${this.config.get('WEB_ORIGIN', { infer: true })}/accept-invitation?token=${token}\nCe lien expire dans 7 jours.`);
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'user.invite', resourceType: 'User', metadata: { email, roles: dto.roleCodes } });
    return { invited: email };
  }

  async setRoles(ctx: AuthContext, membershipId: string, roleCodes: string[]) {
    const m = await this.membership(ctx, membershipId);
    const roles = await this.prisma.role.findMany({ where: { companyId: ctx.companyId!, code: { in: roleCodes } } });
    if (roles.length !== new Set(roleCodes).size || roles.length === 0) throw notFound();
    // ========== Interdit de retirer le rôle ADMIN au dernier administrateur actif ==========
    if (!roleCodes.includes('ADMIN')) await this.assertNotLastAdmin(ctx, m.id);
    await this.prisma.$transaction([
      this.prisma.membershipRole.deleteMany({ where: { companyId: ctx.companyId!, membershipId: m.id } }),
      this.prisma.membershipRole.createMany({ data: roles.map((r) => ({ companyId: ctx.companyId!, membershipId: m.id, roleId: r.id })) }),
    ]);
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'user.roles', resourceType: 'CompanyMembership', resourceId: m.id, metadata: { roles: roleCodes } });
    return { ok: true };
  }

  async setStatus(ctx: AuthContext, membershipId: string, status: 'ACTIVE' | 'SUSPENDED') {
    const m = await this.membership(ctx, membershipId);
    if (status === 'SUSPENDED') {
      if (m.userId === ctx.userId) throw conflict('SELF_DEACTIVATE', 'Vous ne pouvez pas désactiver votre propre accès');
      await this.assertNotLastAdmin(ctx, m.id);
    }
    await this.prisma.companyMembership.update({ where: { id: m.id }, data: { status } });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: status === 'ACTIVE' ? 'user.reactivate' : 'user.deactivate', resourceType: 'CompanyMembership', resourceId: m.id });
    return { ok: true };
  }

  // ========== Révoque toutes les sessions de l'utilisateur ==========
  async revokeSessions(ctx: AuthContext, membershipId: string) {
    const m = await this.membership(ctx, membershipId);
    const r = await this.prisma.refreshToken.updateMany({ where: { userId: m.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'user.sessions.revoke', resourceType: 'CompanyMembership', resourceId: m.id, metadata: { count: r.count } });
    return { revoked: r.count };
  }

  async roles(ctx: AuthContext) {
    const rows = await this.prisma.role.findMany({ where: { companyId: ctx.companyId! }, include: { permissions: { select: { permission: { select: { code: true } } } }, _count: { select: { members: true } } }, orderBy: { name: 'asc' } });
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, isSystem: r.isSystem, memberCount: r._count.members, permissions: r.permissions.map((p) => p.permission.code).sort() }));
  }

  async catalog() {
    return (await this.prisma.permission.findMany({ orderBy: { code: 'asc' } })).map((p) => p.code);
  }

  // ========== Ajustement des permissions d'un rôle : garde-fous de séparation des tâches ==========
  async setRolePermissions(ctx: AuthContext, roleId: string, codes: string[]) {
    const role = await this.prisma.role.findFirst({ where: { id: roleId, companyId: ctx.companyId! } });
    if (!role) throw notFound();
    const perms = await this.prisma.permission.findMany({ where: { code: { in: codes } } });
    if (perms.length !== new Set(codes).size) throw new BadRequestException({ code: 'UNKNOWN_PERMISSION', message: 'Permission inconnue' });
    if (role.code === 'ADMIN' && !codes.includes(PERMISSIONS.USERS_MANAGE)) throw conflict('ADMIN_LOCKOUT', 'Le rôle ADMIN doit conserver users.manage');
    for (const [a, b] of INCOMPATIBLE) {
      if (codes.includes(a) && codes.includes(b)) throw conflict('SEGREGATION_OF_DUTIES', `Les permissions ${a} et ${b} ne peuvent pas cohabiter dans un même rôle`);
    }
    await this.prisma.$transaction([
      this.prisma.rolePermission.deleteMany({ where: { roleId } }),
      this.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId, permissionId: p.id })) }),
    ]);
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'role.permissions', resourceType: 'Role', resourceId: roleId, metadata: { count: codes.length } });
    return { ok: true };
  }

  private async membership(ctx: AuthContext, id: string) {
    const m = await this.prisma.companyMembership.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!m) throw notFound();
    return m;
  }

  private async assertNotLastAdmin(ctx: AuthContext, membershipId: string) {
    const admins = await this.prisma.companyMembership.findMany({ where: { companyId: ctx.companyId!, status: 'ACTIVE', roles: { some: { role: { code: 'ADMIN' } } } }, select: { id: true } });
    if (admins.length === 1 && admins[0].id === membershipId) throw conflict('LAST_ADMIN', 'Impossible : dernier administrateur actif de l\'entreprise');
  }
}
