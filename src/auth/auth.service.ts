import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import type { AppEnv } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { MailService } from '../notifications/mail.service.js';
import { randomUUID } from 'node:crypto';
import { LOCK_MINUTES, MAX_FAILED_LOGINS } from './constants.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';

export interface Session {
  access: string;
  refresh: string;
  csrf: string;
  refreshExpiresAt: Date;
}
export interface ClientInfo { ip?: string; userAgent?: string }

const INVALID = { code: 'INVALID_CREDENTIALS', message: 'Identifiants invalides' };

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  // ========== Connexion : verrouillage progressif, réponse identique si compte inconnu ==========
  async login(emailRaw: string, password: string, client: ClientInfo): Promise<Session> {
    const email = emailRaw.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const locked = !!user?.lockedUntil && user.lockedUntil > new Date();
    const ok = locked ? (await this.passwords.verify(null, password), false) : await this.passwords.verify(user?.passwordHash, password);

    if (!user || !ok) {
      if (user && !locked) {
        const failed = user.failedLogins + 1;
        const lock = failed >= MAX_FAILED_LOGINS;
        await this.prisma.user.update({
          where: { id: user.id },
          data: { failedLogins: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : undefined },
        });
      }
      await this.audit.log({ actorId: user?.id, action: locked ? 'auth.login.locked' : 'auth.login', resourceType: 'User', resourceId: user?.id, result: 'FAILURE', ip: client.ip });
      throw new UnauthorizedException(INVALID);
    }
    if (user.status !== 'ACTIVE') {
      await this.audit.log({ actorId: user.id, action: 'auth.login', resourceType: 'User', resourceId: user.id, result: 'DENIED', ip: client.ip });
      throw new ForbiddenException({ code: 'ACCOUNT_SUSPENDED', message: 'Compte suspendu' });
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });

    // ========== Une seule entreprise active : sélection automatique, sinon l'utilisateur choisit ==========
    const memberships = await this.activeMemberships(user.id);
    const activeCompanyId = !user.isSuperAdmin && memberships.length === 1 ? memberships[0].companyId : null;
    const session = await this.issueSession(user.id, activeCompanyId, randomUUID(), client);
    await this.audit.log({ actorId: user.id, companyId: activeCompanyId, action: 'auth.login', resourceType: 'User', resourceId: user.id, ip: client.ip });
    return session;
  }

  // ========== Rotation du refresh token : un jeton déjà utilisé révoque toute la famille ==========
  async refresh(refreshToken: string | undefined, client: ClientInfo): Promise<Session> {
    const fail = () => new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session invalide ou expirée' });
    if (!refreshToken) throw fail();
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: this.tokens.hashOpaque(refreshToken) } });
    if (!row) throw fail();
    if (row.revokedAt) {
      await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log({ actorId: row.userId, action: 'auth.refresh.reuse_detected', resourceType: 'RefreshToken', resourceId: row.id, result: 'DENIED', ip: client.ip });
      throw fail();
    }
    if (row.expiresAt < new Date()) throw fail();

    const user = await this.prisma.user.findUnique({ where: { id: row.userId } });
    if (!user || user.status !== 'ACTIVE') throw fail();

    // ========== Révocation atomique : si deux requêtes rejouent le même jeton, une seule gagne ==========
    const claimed = await this.prisma.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (claimed.count === 0) throw fail();

    let companyId = row.activeCompanyId;
    if (companyId) {
      const m = await this.prisma.companyMembership.findUnique({ where: { companyId_userId: { companyId, userId: user.id } } });
      if (!m || m.status !== 'ACTIVE') companyId = null;
    }
    const session = await this.issueSession(user.id, companyId, row.familyId, client, row.id);
    return session;
  }

  async logout(refreshToken: string | undefined, client: ClientInfo): Promise<void> {
    if (!refreshToken) return;
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: this.tokens.hashOpaque(refreshToken) } });
    if (!row) return;
    await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.log({ actorId: row.userId, action: 'auth.logout', resourceType: 'User', resourceId: row.userId, ip: client.ip });
  }

  // ========== Changement d'entreprise active : appartenance revalidée côté serveur ==========
  async switchCompany(ctx: AuthContext, companyId: string, refreshToken: string | undefined, client: ClientInfo): Promise<string> {
    const membership = await this.prisma.companyMembership.findUnique({
      where: { companyId_userId: { companyId, userId: ctx.userId } },
      include: { company: true },
    });
    // ========== Même réponse que l'entreprise existe ou non : pas de fuite d'existence ==========
    if (ctx.isSuperAdmin || !membership || membership.status !== 'ACTIVE' || membership.company.status === 'ARCHIVED') {
      await this.audit.log({ actorId: ctx.userId, action: 'auth.switch_company', resourceType: 'Company', result: 'DENIED', ip: client.ip });
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Accès refusé' });
    }
    if (refreshToken) {
      await this.prisma.refreshToken.updateMany({
        where: { tokenHash: this.tokens.hashOpaque(refreshToken), userId: ctx.userId, revokedAt: null },
        data: { activeCompanyId: companyId },
      });
    }
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'auth.switch_company', resourceType: 'Company', resourceId: companyId, ip: client.ip });
    return this.tokens.signAccess({ sub: ctx.userId, cid: companyId });
  }

  // ========== Changement de mot de passe par l'utilisateur connecté : toutes les autres sessions sont fermées ==========
  async changePassword(ctx: AuthContext, current: string, next: string, client: ClientInfo): Promise<Session> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId } });
    if (!(await this.passwords.verify(user.passwordHash, current))) {
      throw new BadRequestException({ code: 'CURRENT_PASSWORD_INVALID', message: 'Mot de passe actuel incorrect' });
    }
    this.passwords.assertStrong(next);
    if (next === current) throw new BadRequestException({ code: 'SAME_PASSWORD', message: 'Le nouveau mot de passe doit être différent de l\'actuel' });
    const passwordHash = await this.passwords.hash(next);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false, failedLogins: 0, lockedUntil: null } }),
      this.prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.audit.log({ actorId: user.id, companyId: ctx.companyId, action: 'auth.password.change', resourceType: 'User', resourceId: user.id, ip: client.ip });
    return this.issueSession(user.id, ctx.companyId, randomUUID(), client);
  }

  async me(ctx: AuthContext) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId } });
    const memberships = ctx.isSuperAdmin ? [] : await this.activeMemberships(ctx.userId);
    return {
      user: { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName },
      isSuperAdmin: ctx.isSuperAdmin,
      mustChangePassword: user.mustChangePassword,
      companyId: ctx.companyId,
      roles: ctx.roles,
      permissions: ctx.permissions,
      memberships: memberships.map((m) => ({ companyId: m.companyId, companyName: m.company.name, companyStatus: m.company.status })),
    };
  }

  // ========== Mot de passe oublié : réponse identique que le compte existe ou non ==========
  async forgotPassword(emailRaw: string, client: ClientInfo): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: emailRaw.trim().toLowerCase() } });
    if (!user || user.status === 'SUSPENDED') return;
    const { token, hash } = this.tokens.newOpaque();
    await this.prisma.passwordResetToken.create({ data: { userId: user.id, tokenHash: hash, expiresAt: new Date(Date.now() + 60 * 60_000) } });
    const origin = this.config.get('WEB_ORIGIN', { infer: true });
    await this.mail.send(user.email, 'Réinitialisation de votre mot de passe Averi', `${origin}/reset-password?token=${token}\nCe lien expire dans 1 heure.`);
    await this.audit.log({ actorId: user.id, action: 'auth.password.forgot', resourceType: 'User', resourceId: user.id, ip: client.ip });
  }

  async resetPassword(token: string, newPassword: string, client: ClientInfo): Promise<void> {
    const bad = () => new UnauthorizedException({ code: 'RESET_TOKEN_INVALID', message: 'Lien invalide ou expiré' });
    const row = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash: this.tokens.hashOpaque(token) } });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw bad();
    this.passwords.assertStrong(newPassword);
    const passwordHash = await this.passwords.hash(newPassword);
    const claimed = await this.prisma.passwordResetToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count === 0) throw bad();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: row.userId }, data: { passwordHash, mustChangePassword: false, failedLogins: 0, lockedUntil: null, status: 'ACTIVE' } }),
      // ========== Toutes les sessions existantes sont révoquées ==========
      this.prisma.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.audit.log({ actorId: row.userId, action: 'auth.password.reset', resourceType: 'User', resourceId: row.userId, ip: client.ip });
  }

  // ========== Acceptation d'invitation : crée le compte (ou rattache un compte existant) et l'appartenance ==========
  async acceptInvitation(dto: { token: string; firstName?: string; lastName?: string; password?: string }, client: ClientInfo) {
    const bad = () => new UnauthorizedException({ code: 'INVITATION_INVALID', message: 'Invitation invalide ou expirée' });
    const inv = await this.prisma.invitation.findUnique({ where: { tokenHash: this.tokens.hashOpaque(dto.token) }, include: { company: true } });
    if (!inv || inv.acceptedAt || inv.expiresAt < new Date() || inv.company.status === 'ARCHIVED') throw bad();

    const existing = await this.prisma.user.findUnique({ where: { email: inv.email } });
    if (existing?.status === 'SUSPENDED') throw new ForbiddenException({ code: 'ACCOUNT_SUSPENDED', message: 'Compte suspendu' });
    let passwordHash: string | undefined;
    if (!existing) {
      if (!dto.password) throw new BadRequestException({ code: 'PASSWORD_REQUIRED', message: 'Un mot de passe est requis' });
      this.passwords.assertStrong(dto.password);
      passwordHash = await this.passwords.hash(dto.password);
    }
    const roles = await this.prisma.role.findMany({ where: { companyId: inv.companyId, code: { in: inv.roleCodes } } });
    const userId = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.invitation.updateMany({ where: { id: inv.id, acceptedAt: null }, data: { acceptedAt: new Date() } });
      if (claimed.count === 0) throw bad();
      // ========== Un compte existant n'est jamais modifié (mot de passe conservé) : seule l'appartenance est ajoutée ==========
      const user = existing ?? (await tx.user.create({
        data: { email: inv.email, passwordHash, status: 'ACTIVE', firstName: dto.firstName ?? inv.firstName ?? '-', lastName: dto.lastName ?? inv.lastName ?? '-' },
      }));
      const membership = await tx.companyMembership.upsert({
        where: { companyId_userId: { companyId: inv.companyId, userId: user.id } },
        update: { status: 'ACTIVE' },
        create: { companyId: inv.companyId, userId: user.id, status: 'ACTIVE' },
      });
      // ========== Invitation d'un employé : le compte est lié à sa fiche (une seule fois) ==========
      if (inv.employeeId) await tx.employee.updateMany({ where: { id: inv.employeeId, companyId: inv.companyId, userId: null }, data: { userId: user.id } });
      for (const r of roles) {
        await tx.membershipRole.upsert({
          where: { membershipId_roleId: { membershipId: membership.id, roleId: r.id } },
          update: {}, create: { companyId: inv.companyId, membershipId: membership.id, roleId: r.id },
        });
      }
      return user.id;
    });
    await this.audit.log({ actorId: userId, companyId: inv.companyId, action: 'auth.invitation.accept', resourceType: 'Invitation', resourceId: inv.id, ip: client.ip });
    return { ok: true, existingAccount: !!existing };
  }

  private activeMemberships(userId: string) {
    return this.prisma.companyMembership.findMany({
      where: { userId, status: 'ACTIVE', company: { status: { not: 'ARCHIVED' } } },
      include: { company: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  private async issueSession(userId: string, companyId: string | null, familyId: string, client: ClientInfo, replaces?: string): Promise<Session> {
    const { token, hash } = this.tokens.newOpaque();
    const ttlDays = this.config.get('REFRESH_TTL_DAYS', { infer: true });
    const expiresAt = new Date(Date.now() + ttlDays * 86_400_000);
    const created = await this.prisma.refreshToken.create({
      data: { userId, familyId, tokenHash: hash, expiresAt, activeCompanyId: companyId, ip: client.ip, userAgent: client.userAgent?.slice(0, 250) },
    });
    if (replaces) await this.prisma.refreshToken.update({ where: { id: replaces }, data: { replacedById: created.id } });
    return {
      access: await this.tokens.signAccess({ sub: userId, cid: companyId }),
      refresh: token,
      csrf: this.tokens.newCsrf(),
      refreshExpiresAt: expiresAt,
    };
  }
}
