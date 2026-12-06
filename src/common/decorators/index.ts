import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthContext, AuthedRequest } from '../auth-context.js';
import type { PermissionCode } from '../permissions.js';

export const IS_PUBLIC = 'averi:public';
export const PLATFORM_ONLY = 'averi:platformOnly';
export const AUTHENTICATED_ONLY = 'averi:authenticatedOnly';
export const PERMISSIONS_KEY = 'averi:permissions';
export const ANY_PERMISSIONS_KEY = 'averi:anyPermissions';

// ========== Route publique (login, mot de passe oublié...) ==========
export const Public = () => SetMetadata(IS_PUBLIC, true);
// ========== Réservée au Super Administrateur ==========
export const PlatformOnly = () => SetMetadata(PLATFORM_ONLY, true);
// ========== Tout utilisateur connecté, sans entreprise requise (ex : /auth/me) ==========
export const AuthenticatedOnly = () => SetMetadata(AUTHENTICATED_ONLY, true);
// ========== Entreprise sélectionnée + toutes les permissions listées ==========
export const RequirePermissions = (...codes: PermissionCode[]) => SetMetadata(PERMISSIONS_KEY, codes);

// ========== Entreprise sélectionnée + AU MOINS UNE des permissions listées ==========
export const RequireAnyPermission = (...codes: PermissionCode[]) => SetMetadata(ANY_PERMISSIONS_KEY, codes);

// ========== Injection du contexte serveur dans les contrôleurs ==========
export const Ctx = createParamDecorator((_: unknown, host: ExecutionContext): AuthContext => {
  const req = host.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new Error('AuthContext absent : route non protégée');
  return req.auth;
});
