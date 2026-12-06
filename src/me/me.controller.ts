import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PageQuery } from '../common/pagination/page.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { MeService } from './me.service.js';

class CorrectionDto {
  @IsString() @MaxLength(30) field!: string;
  @IsString() @MinLength(1) @MaxLength(500) proposedValue!: string;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
class DecideDto { @IsOptional() @IsString() @MaxLength(300) note?: string }
class CorrQuery extends PageQuery { @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED']) status?: string }

// ========== Espace employé : permission self.read, données limitées à SA fiche (déduite du jeton) ==========
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}
  @RequirePermissions(P.SELF_READ) @Get() profile(@Ctx() c: AuthContext) { return this.me.profile(c); }
  @RequirePermissions(P.SELF_READ) @Get('home') home(@Ctx() c: AuthContext) { return this.me.home(c); }
  @RequirePermissions(P.SELF_READ) @Get('payslips') payslips(@Ctx() c: AuthContext, @Query() q: PageQuery) { return this.me.payslipList(c, q); }
  @RequirePermissions(P.SELF_READ) @Get('payslips/:id/download-url') payslipUrl(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.me.payslipUrl(c, id); }
  @RequirePermissions(P.SELF_READ) @Get('payments') payments(@Ctx() c: AuthContext, @Query() q: PageQuery) { return this.me.payments(c, q); }
  @RequirePermissions(P.SELF_READ) @Get('documents') documents(@Ctx() c: AuthContext, @Query() q: PageQuery) { return this.me.documents(c, q); }
  @RequirePermissions(P.SELF_READ) @Get('documents/:id/download-url') docUrl(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.me.documentUrl(c, id); }
  @RequirePermissions(P.SELF_READ) @HttpCode(201) @Post('correction-requests') request(@Ctx() c: AuthContext, @Body() d: CorrectionDto) { return this.me.requestCorrection(c, d.field, d.proposedValue, d.reason); }
  @RequirePermissions(P.SELF_READ) @Get('correction-requests') mine(@Ctx() c: AuthContext) { return this.me.myCorrections(c); }
}

// ========== Traitement RH des demandes ==========
@Controller('correction-requests')
export class CorrectionAdminController {
  constructor(private readonly me: MeService) {}
  @RequirePermissions(P.EMPLOYEES_UPDATE) @Get() list(@Ctx() c: AuthContext, @Query() q: CorrQuery) { return this.me.listCorrections(c, q); }
  @RequirePermissions(P.EMPLOYEES_UPDATE) @HttpCode(200) @Post(':id/approve') approve(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: DecideDto) { return this.me.decide(c, id, true, d.note); }
  @RequirePermissions(P.EMPLOYEES_UPDATE) @HttpCode(200) @Post(':id/reject') reject(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: DecideDto) { return this.me.decide(c, id, false, d.note); }
}
