import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthedRequest } from '../auth-context.js';
import { ANY_PERMISSIONS_KEY, AUTHENTICATED_ONLY, IS_PUBLIC, PERMISSIONS_KEY, PLATFORM_ONLY } from '../decorators/index.js';

// ========== Refus par défaut : toute route doit déclarer explicitement sa politique d'accès ==========
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
    if (!auth) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Accès refusé' });

    // ========== Mot de passe provisoire : seules les routes de session restent ouvertes jusqu'au changement ==========
    if (auth.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_ONLY, targets)) {
      throw new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Changez votre mot de passe provisoire pour continuer' });
    }
    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_ONLY, targets)) {
      if (!auth.isSuperAdmin) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Accès refusé' });
      return true;
    }
    if (this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_ONLY, targets)) return true;

    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets);
    const anyOf = this.reflector.getAllAndOverride<string[]>(ANY_PERMISSIONS_KEY, targets);
    if (!required && anyOf) {
      if (!auth.companyId) throw new ForbiddenException({ code: 'TENANT_REQUIRED', message: 'Sélectionnez une entreprise' });
      if (!anyOf.some((p) => auth.permissions.includes(p))) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Permission insuffisante' });
      return true;
    }
    if (!required) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Accès refusé' });
    if (!auth.companyId) throw new ForbiddenException({ code: 'TENANT_REQUIRED', message: 'Sélectionnez une entreprise' });
    if (!required.every((p) => auth.permissions.includes(p))) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Permission insuffisante' });
    }
    return true;
  }
}
