import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthContextService } from '../../auth/auth-context.service.js';
import { COOKIE_ACCESS, COOKIE_CSRF, HEADER_CSRF } from '../../auth/constants.js';
import { TokenService } from '../../auth/token.service.js';
import type { AuthedRequest } from '../auth-context.js';
import { IS_PUBLIC } from '../decorators/index.js';

const SAFE = ['GET', 'HEAD', 'OPTIONS'];

// ========== Garde globale : authentifie via cookie HttpOnly, applique le CSRF, construit l'AuthContext ==========
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly contexts: AuthContextService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = req.cookies?.[COOKIE_ACCESS] as string | undefined;
    if (!token) throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Authentification requise' });
    const payload = await this.tokens.verifyAccess(token);

    // ========== CSRF double-submit : cookie lisible + en-tête identiques sur toute requête modifiante ==========
    if (!SAFE.includes(req.method)) {
      const cookie = req.cookies?.[COOKIE_CSRF] as string | undefined;
      const header = req.headers[HEADER_CSRF];
      if (!cookie || typeof header !== 'string' || !this.tokens.safeEqual(cookie, header)) {
        throw new ForbiddenException({ code: 'CSRF_INVALID', message: 'Jeton CSRF invalide' });
      }
    }
    const site = req.headers['x-establishment-id'];
    req.auth = await this.contexts.build(payload, req.method, req.originalUrl ?? req.url, typeof site === 'string' ? site : undefined);
    return true;
  }
}
