import { Body, Controller, ForbiddenException, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Response } from 'express';
import type { AuthContext, AuthedRequest } from '../common/auth-context.js';
import { AuthenticatedOnly, Ctx, Public } from '../common/decorators/index.js';
import type { AppEnv } from '../config/env.js';
import { AuthService, ClientInfo, Session } from './auth.service.js';
import { COOKIE_ACCESS, COOKIE_CSRF, COOKIE_REFRESH, HEADER_CSRF } from './constants.js';
import { AcceptInvitationDto, ChangePasswordDto, ForgotPasswordDto, LoginDto, ResetPasswordDto, SwitchCompanyDto } from './dto/auth.dto.js';
import { TokenService } from './token.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @Public() @Throttle({ default: { limit: 10, ttl: 60_000 } }) @HttpCode(200)
  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.login(dto.email, dto.password, this.client(req));
    this.setCookies(res, session);
    return { ok: true };
  }

  @Public() @HttpCode(200)
  @Post('refresh')
  async refresh(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    // ========== Route publique côté garde : le CSRF est contrôlé ici ==========
    this.assertCsrf(req);
    const session = await this.auth.refresh(req.cookies?.[COOKIE_REFRESH] as string | undefined, this.client(req));
    this.setCookies(res, session);
    return { ok: true };
  }

  @Public() @HttpCode(204)
  @Post('logout')
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[COOKIE_REFRESH] as string | undefined, this.client(req));
    this.clearCookies(res);
  }

  @AuthenticatedOnly()
  @Get('me')
  me(@Ctx() ctx: AuthContext) {
    return this.auth.me(ctx);
  }

  @AuthenticatedOnly() @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(200)
  @Post('change-password')
  async changePassword(@Ctx() ctx: AuthContext, @Body() dto: ChangePasswordDto, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.changePassword(ctx, dto.currentPassword, dto.newPassword, this.client(req));
    this.setCookies(res, session);
    return { ok: true };
  }

  @AuthenticatedOnly() @HttpCode(200)
  @Post('switch-company')
  async switchCompany(@Ctx() ctx: AuthContext, @Body() dto: SwitchCompanyDto, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const access = await this.auth.switchCompany(ctx, dto.companyId, req.cookies?.[COOKIE_REFRESH] as string | undefined, this.client(req));
    res.cookie(COOKIE_ACCESS, access, this.opts('/api/v1', this.config.get('ACCESS_TTL_SECONDS', { infer: true }) * 1000));
    return { ok: true };
  }

  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(204)
  @Post('forgot-password')
  async forgot(@Body() dto: ForgotPasswordDto, @Req() req: AuthedRequest) {
    await this.auth.forgotPassword(dto.email, this.client(req));
  }

  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(204)
  @Post('reset-password')
  async reset(@Body() dto: ResetPasswordDto, @Req() req: AuthedRequest) {
    await this.auth.resetPassword(dto.token, dto.newPassword, this.client(req));
  }

  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(200)
  @Post('accept-invitation')
  accept(@Body() dto: AcceptInvitationDto, @Req() req: AuthedRequest) {
    return this.auth.acceptInvitation(dto, this.client(req));
  }

  private client(req: AuthedRequest): ClientInfo {
    return { ip: req.ip, userAgent: req.headers['user-agent'] };
  }

  private assertCsrf(req: AuthedRequest) {
    const cookie = req.cookies?.[COOKIE_CSRF] as string | undefined;
    const header = req.headers[HEADER_CSRF];
    if (!cookie || typeof header !== 'string' || !this.tokens.safeEqual(cookie, header)) {
      throw new ForbiddenException({ code: 'CSRF_INVALID', message: 'Jeton CSRF invalide' });
    }
  }

  private opts(path: string, maxAge: number, httpOnly = true): CookieOptions {
    return { httpOnly, secure: this.config.get('COOKIE_SECURE', { infer: true }), sameSite: 'strict', path, maxAge };
  }

  private setCookies(res: Response, s: Session) {
    const accessMs = this.config.get('ACCESS_TTL_SECONDS', { infer: true }) * 1000;
    const refreshMs = s.refreshExpiresAt.getTime() - Date.now();
    res.cookie(COOKIE_ACCESS, s.access, this.opts('/api/v1', accessMs));
    res.cookie(COOKIE_REFRESH, s.refresh, this.opts('/api/v1/auth', refreshMs));
    // ========== Cookie CSRF lisible par le front (double-submit), valable autant que la session ==========
    res.cookie(COOKIE_CSRF, s.csrf, this.opts('/', refreshMs, false));
  }

  private clearCookies(res: Response) {
    res.clearCookie(COOKIE_ACCESS, { path: '/api/v1' });
    res.clearCookie(COOKIE_REFRESH, { path: '/api/v1/auth' });
    res.clearCookie(COOKIE_CSRF, { path: '/' });
  }
}
