import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AppEnv } from '../config/env.js';

export interface AccessPayload {
  sub: string;
  // ========== Entreprise active : indication seulement, revalidée en base à chaque requête ==========
  cid: string | null;
}

@Injectable()
export class TokenService {
  constructor(private readonly jwt: JwtService, private readonly config: ConfigService<AppEnv, true>) {}

  signAccess(payload: AccessPayload): Promise<string> {
    return this.jwt.signAsync(payload, { expiresIn: this.config.get('ACCESS_TTL_SECONDS', { infer: true }) });
  }

  async verifyAccess(token: string): Promise<AccessPayload> {
    try {
      return await this.jwt.verifyAsync<AccessPayload>(token, { algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session invalide ou expirée' });
    }
  }

  // ========== Ticket WebSocket : 60 s, usage unique par connexion (le proxy du front ne relaie pas les cookies vers l'API) ==========
  signTicket(payload: AccessPayload): Promise<string> {
    return this.jwt.signAsync({ ...payload, typ: 'ws' }, { expiresIn: 60 });
  }

  async verifyTicket(token: string): Promise<AccessPayload | null> {
    try {
      const p = await this.jwt.verifyAsync<AccessPayload & { typ?: string }>(token, { algorithms: ['HS256'] });
      return p.typ === 'ws' ? { sub: p.sub, cid: p.cid } : null;
    } catch {
      return null;
    }
  }

  // ========== Jeton opaque : seul son hash SHA-256 est stocké en base ==========
  newOpaque(): { token: string; hash: string } {
    const token = randomBytes(48).toString('base64url');
    return { token, hash: this.hashOpaque(token) };
  }

  hashOpaque(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  newCsrf(): string {
    return randomBytes(24).toString('base64url');
  }

  safeEqual(a: string, b: string): boolean {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    return ba.length === bb.length && timingSafeEqual(ba, bb);
  }
}
