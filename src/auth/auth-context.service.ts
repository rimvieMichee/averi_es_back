import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { PrismaService } from '../database/prisma.service.js';
import type { AccessPayload } from './token.service.js';

// ========== Construit l'AuthContext depuis la base : utilisateur, appartenance, rôles, permissions ==========
@Injectable()
export class AuthContextService {
  constructor(private readonly prisma: PrismaService) {}

  async build(payload: AccessPayload, method: string, path = '', establishmentId?: string): Promise<AuthContext> {
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session invalide ou expirée' });
    }
    const base: AuthContext = {
      userId: user.id, email: user.email, isSuperAdmin: user.isSuperAdmin,
      companyId: null, membershipId: null, companyStatus: null, roles: [], permissions: [],
      mustChangePassword: user.mustChangePassword, establishmentId: null,
    };
    // ========== Le Super Admin n'a jamais de contexte entreprise ==========
    if (user.isSuperAdmin || !payload.cid) return base;

    const membership = await this.prisma.companyMembership.findUnique({
      where: { companyId_userId: { companyId: payload.cid, userId: user.id } },
      include: { company: { include: { settings: true } }, roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } },
    });
    // ========== Appartenance révoquée ou suspendue : effet immédiat, sans attendre l'expiration du jeton ==========
    if (!membership || membership.status !== 'ACTIVE') {
      throw new UnauthorizedException({ code: 'MEMBERSHIP_INVALID', message: 'Accès à cette entreprise révoqué' });
    }
    const status = membership.company.status;
    if (status === 'ARCHIVED') {
      throw new ForbiddenException({ code: 'COMPANY_ARCHIVED', message: 'Entreprise archivée' });
    }
    // ========== Politique : entreprise suspendue = lecture seule, aucune écriture ==========
    if (status === 'SUSPENDED' && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !path.includes('/auth/change-password')) {
      throw new ForbiddenException({ code: 'COMPANY_SUSPENDED', message: 'Entreprise suspendue : lecture seule' });
    }
    // ========== Abonnement : sans abonnement vivant (ou au-delà de la période de grâce), lecture seule ==========
    const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    if (isWrite && !path.includes('/auth/')) {
      const live = await this.prisma.subscription.findFirst({ where: { companyId: membership.companyId, status: { in: ['ACTIVE', 'GRACE'] } }, orderBy: { endsAt: 'desc' } });
      const graceDays = membership.company.settings?.graceDays ?? 15;
      if (!live || live.endsAt.getTime() + graceDays * 86_400_000 < Date.now()) {
        throw new ForbiddenException({ code: 'SUBSCRIPTION_INACTIVE', message: 'Abonnement inactif : lecture seule' });
      }
    }
    // ========== L'établissement demandé doit appartenir à l'entreprise active ==========
    if (establishmentId) {
      const valid = /^[0-9a-f-]{36}$/i.test(establishmentId)
        && await this.prisma.establishment.findFirst({ where: { id: establishmentId, companyId: membership.companyId }, select: { id: true } });
      if (!valid) throw new NotFoundException({ code: 'SITE_NOT_FOUND', message: 'Établissement introuvable' });
    }
    const perms = new Set<string>();
    for (const mr of membership.roles) for (const rp of mr.role.permissions) perms.add(rp.permission.code);
    return {
      ...base,
      companyId: membership.companyId,
      membershipId: membership.id,
      companyStatus: status,
      roles: membership.roles.map((r) => r.role.code),
      permissions: [...perms],
      establishmentId: establishmentId || null,
    };
  }
}
