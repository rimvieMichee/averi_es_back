import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { IsISO8601, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, PlatformOnly, RequirePermissions } from '../common/decorators/index.js';
import { conflict, notFound } from '../common/errors.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { validateRuleParameters } from '../payroll-engine/engine.js';
import { AuditService } from '../audit/audit.service.js';
import { CalculateDto, CreatePeriodDto, PeriodListQuery, ResultsQuery, SetVariablesDto } from './dto/payroll.dto.js';
import { PayrollService } from './payroll.service.js';
import { WorkflowService } from './workflow.service.js';

class DecisionDto {
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
  // ========== Exception explicite (petite entreprise) : motif obligatoire, tracée ==========
  @IsOptional() @IsString() @MaxLength(500) exceptionReason?: string;
}
class RejectDto { @IsString() @MaxLength(500) comment!: string }

@Controller('payroll')
export class PayrollController {
  constructor(private readonly payroll: PayrollService, private readonly workflow: WorkflowService) {}

  @RequirePermissions(P.PAYROLL_READ) @Get('rules') rules() { return this.payroll.rules(); }

  @RequirePermissions(P.PAYROLL_READ) @Get('periods') list(@Ctx() c: AuthContext, @Query() q: PeriodListQuery) { return this.payroll.listPeriods(c, q); }
  @RequirePermissions(P.PAYROLL_CALCULATE) @Post('periods') create(@Ctx() c: AuthContext, @Body() d: CreatePeriodDto) { return this.payroll.createPeriod(c, d); }
  @RequirePermissions(P.PAYROLL_READ) @Get('periods/:id') get(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.payroll.getPeriod(c, id); }

  @RequirePermissions(P.PAYROLL_CALCULATE) @Get('periods/:id/population')
  population(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.payroll.population(c, id); }
  @RequirePermissions(P.PAYROLL_CALCULATE) @Get('periods/:id/variables')
  variables(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.payroll.variables(c, id); }
  @RequirePermissions(P.PAYROLL_CALCULATE) @Put('periods/:id/variables')
  setVariables(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: SetVariablesDto) { return this.payroll.setVariables(c, id, d.items); }

  @RequirePermissions(P.PAYROLL_CALCULATE) @HttpCode(200) @Post('periods/:id/calculate')
  calculate(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: CalculateDto) { return this.payroll.calculate(c, id, d.employeeIds); }

  // ========== Commandes métier explicites (jamais de changement de statut générique) ==========
  @RequirePermissions(P.PAYROLL_SUBMIT) @HttpCode(200) @Post('periods/:id/submit')
  submit(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.workflow.submit(c, id); }
  @RequirePermissions(P.PAYROLL_APPROVE) @HttpCode(200) @Post('periods/:id/approve')
  approve(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: DecisionDto) { return this.workflow.approve(c, id, d); }
  @RequirePermissions(P.PAYROLL_APPROVE) @HttpCode(200) @Post('periods/:id/reject')
  reject(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: RejectDto) { return this.workflow.reject(c, id, d.comment); }
  @RequirePermissions(P.PAYROLL_CLOSE) @HttpCode(200) @Post('periods/:id/close')
  close(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.workflow.close(c, id); }
  @RequirePermissions(P.PAYROLL_CALCULATE) @HttpCode(200) @Post('periods/:id/cancel')
  cancel(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: RejectDto) { return this.workflow.cancel(c, id, d.comment); }

  @RequirePermissions(P.PAYROLL_READ) @Get('periods/:id/results')
  results(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: ResultsQuery) { return this.payroll.results(c, id, q); }
  @RequirePermissions(P.PAYROLL_READ) @Get('periods/:id/results/:payrollId')
  detail(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('payrollId', ParseUUIDPipe) pid: string) { return this.payroll.detail(c, id, pid); }
}


class CreateRuleDto {
  @IsString() @MinLength(2) @MaxLength(50) code!: string;
  @IsOptional() @IsString() @MaxLength(2) country?: string;
  @IsISO8601() effectiveFrom!: string;
  @IsOptional() @IsISO8601() effectiveTo?: string;
  @IsObject() parameters!: Record<string, unknown>;
}
class ValidateRuleDto {
  @IsString() @MinLength(3) @MaxLength(150) validatedBy!: string;
  @IsIn(['CONFIRM']) confirm!: 'CONFIRM';
}

// ========== Jeux de règles : créés et validés par la plateforme, immuables une fois créés ==========
@PlatformOnly()
@Controller('platform/payroll-rules')
export class PayrollRulesController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get() list() { return this.prisma.payrollRuleVersion.findMany({ orderBy: [{ code: 'asc' }, { version: 'desc' }] }); }

  // ========== Toute création est un jeu de DÉMONSTRATION tant qu'un professionnel ne l'a pas validé ==========
  @Post()
  async create(@Ctx() ctx: AuthContext, @Body() d: CreateRuleDto) {
    try { validateRuleParameters(d.parameters); } catch (e) { throw conflict('INVALID_RULES', (e as Error).message); }
    const last = await this.prisma.payrollRuleVersion.findFirst({ where: { code: d.code }, orderBy: { version: 'desc' } });
    const row = await this.prisma.payrollRuleVersion.create({ data: { code: d.code, country: d.country ?? 'BF', version: (last?.version ?? 0) + 1, effectiveFrom: new Date(d.effectiveFrom), effectiveTo: d.effectiveTo ? new Date(d.effectiveTo) : null, isDemo: true, parameters: d.parameters as Prisma.InputJsonValue } });
    await this.audit.log({ actorId: ctx.userId, action: 'platform.payroll_rule.create', resourceType: 'PayrollRuleVersion', resourceId: row.id, metadata: { code: d.code, version: row.version } });
    return row;
  }

  // ========== Validation métier par un professionnel nommé : seul moyen de lever le statut démonstration ==========
  @HttpCode(200) @Post(':id/validate')
  async validate(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: ValidateRuleDto) {
    const r = await this.prisma.payrollRuleVersion.findUnique({ where: { id } });
    if (!r) throw notFound();
    const row = await this.prisma.payrollRuleVersion.update({ where: { id }, data: { isDemo: false, validatedBy: d.validatedBy, validatedAt: new Date() } });
    await this.audit.log({ actorId: ctx.userId, action: 'platform.payroll_rule.validate', resourceType: 'PayrollRuleVersion', resourceId: id, metadata: { validatedBy: d.validatedBy } });
    return row;
  }
}
void IsInt; void Max; void Min; void Type;
