import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { CandidatesQuery, CreatePayoutDto, MarkPayoutDto, PayoutListQuery, RejectPayoutDto } from './payouts.dto.js';
import { PayoutsService } from './payouts.service.js';

// ========== Listes de paiement : RH/comptable/DG soumettent, le DG valide, la RH coche les paiements reçus ==========
@Controller('payouts')
export class PayoutsController {
  constructor(private readonly payouts: PayoutsService) {}

  @RequirePermissions(P.PAYOUTS_READ) @Get() list(@Ctx() c: AuthContext, @Query() q: PayoutListQuery) { return this.payouts.list(c, q); }
  @RequirePermissions(P.PAYOUTS_SUBMIT) @Get('candidates') candidates(@Ctx() c: AuthContext, @Query() q: CandidatesQuery) { return this.payouts.candidates(c, q.month); }
  @RequirePermissions(P.PAYOUTS_READ) @Get(':id') one(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.payouts.one(c, id); }
  @RequirePermissions(P.PAYOUTS_SUBMIT) @HttpCode(201) @Post() create(@Ctx() c: AuthContext, @Body() d: CreatePayoutDto) { return this.payouts.create(c, d); }
  @RequirePermissions(P.PAYOUTS_VALIDATE) @HttpCode(200) @Post(':id/validate') validate(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.payouts.validate(c, id); }
  @RequirePermissions(P.PAYOUTS_VALIDATE) @HttpCode(200) @Post(':id/reject') reject(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: RejectPayoutDto) { return this.payouts.reject(c, id, d.reason); }
  @RequirePermissions(P.PAYOUTS_MARK) @HttpCode(200) @Post(':id/mark') mark(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: MarkPayoutDto) { return this.payouts.mark(c, id, d); }
}
