import { Controller, ForbiddenException, Get } from '@nestjs/common';
import { TokenService } from '../auth/token.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { AuthenticatedOnly, Ctx } from '../common/decorators/index.js';
import { PrismaService } from '../database/prisma.service.js';
import { PayoutsService } from '../payouts/payouts.service.js';

@Controller()
export class RealtimeController {
  constructor(private readonly tokens: TokenService, private readonly prisma: PrismaService, private readonly payouts: PayoutsService) {}

  // ========== Ticket de connexion WebSocket (valable 60 s) ==========
  @AuthenticatedOnly() @Get('realtime/ticket')
  async ticket(@Ctx() c: AuthContext) {
    return { ticket: await this.tokens.signTicket({ sub: c.userId, cid: c.companyId }) };
  }

  // ========== Compteurs du menu : notifications non lues, listes de paiement qui attendent une action de l'utilisateur ==========
  @AuthenticatedOnly() @Get('badges')
  async badges(@Ctx() c: AuthContext) {
    if (!c.companyId) throw new ForbiddenException({ code: 'TENANT_REQUIRED', message: 'Sélectionnez une entreprise' });
    const can = (p: string) => c.permissions.includes(p);
    const [notifications, toValidate, toPay] = await Promise.all([
      this.prisma.notification.count({ where: { companyId: c.companyId, userId: c.userId, readAt: null } }),
      this.payouts.toValidateCount(c),
      can('payouts.mark') ? this.prisma.payoutList.count({ where: { companyId: c.companyId, status: 'VALIDATED', lines: { some: { paidAt: null } } } }) : 0,
    ]);
    return { notifications, payouts: toValidate + toPay };
  }
}
