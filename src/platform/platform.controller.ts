import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { AuthenticatedOnly, Ctx, PlatformOnly } from '../common/decorators/index.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { CompaniesService } from './companies.service.js';
import { DashboardService } from './dashboard.service.js';
import {
  AdminInviteDto, AssignPlanDto, AuditQuery, CompanyListQuery, CompanyStatusDto, CreateCompanyDto, CreatePlanDto,
  InvoiceListQuery, RecordInvoicePaymentDto, SubscriptionListQuery, UpdateCompanyDto, UpdatePlanDto,
} from './dto/platform.dto.js';
import { PlansService } from './plans.service.js';
import { SubscriptionsService } from './subscriptions.service.js';

// ========== Routes plateforme : Super Admin uniquement (PlatformOnly sur toute la classe) ==========
@PlatformOnly()
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly companies: CompaniesService,
    private readonly plans: PlansService,
    private readonly subs: SubscriptionsService,
    private readonly dashboard: DashboardService,
    private readonly contracts: ContractsService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get('dashboard') overview() { return this.dashboard.overview(); }
  @Get('audit') audit(@Query() q: AuditQuery) { return this.dashboard.audit(q); }

  @Post('companies') create(@Ctx() ctx: AuthContext, @Body() dto: CreateCompanyDto) { return this.companies.create(ctx, dto); }
  @Get('companies') list(@Query() q: CompanyListQuery) { return this.companies.list(q); }
  @Get('companies/:id') detail(@Param('id', ParseUUIDPipe) id: string) { return this.companies.detail(id); }
  @Patch('companies/:id') update(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCompanyDto) { return this.companies.update(ctx, id, dto); }
  @Patch('companies/:id/status') status(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CompanyStatusDto) { return this.companies.setStatus(ctx, id, dto); }

  @HttpCode(201) @Post('companies/:id/admin')
  inviteAdmin(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminInviteDto) { return this.companies.inviteAdmin(ctx, id, dto); }

  @Post('companies/:id/subscriptions')
  assign(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignPlanDto) { return this.subs.assignPlan(ctx, id, dto); }

  @Get('plans') listPlans() { return this.plans.list(); }
  @Post('plans') createPlan(@Ctx() ctx: AuthContext, @Body() dto: CreatePlanDto) { return this.plans.create(ctx, dto); }
  @Patch('plans/:id') updatePlan(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlanDto) { return this.plans.update(ctx, id, dto); }

  @Get('subscriptions') listSubs(@Query() q: SubscriptionListQuery) { return this.subs.list(q); }
  // ========== Tâches périodiques (planification automatique en phase 9) : abonnements, contrats échus, alertes ==========
  @HttpCode(200) @Post('subscriptions/sweep')
  async sweep() {
    const subscriptions = await this.subs.sweep();
    const contractsExpired = await this.contracts.expireDue();
    const alertsCreated = await this.notifications.generateContractAlerts();
    return { ...subscriptions, contractsExpired, alertsCreated };
  }

  @Get('invoices') listInvoices(@Query() q: InvoiceListQuery) { return this.subs.listInvoices(q); }

  @Post('invoices/:id/payments')
  pay(@Ctx() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Headers('idempotency-key') key: string | undefined, @Body() dto: RecordInvoicePaymentDto) {
    // ========== Clé d'idempotence obligatoire sur tout règlement ==========
    if (!key || key.length < 8 || key.length > 100) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'En-tête Idempotency-Key obligatoire (8 à 100 caractères)' });
    return this.subs.recordPayment(ctx, id, key, dto);
  }
}

// ========== Côté entreprise : abonnement courant (tout utilisateur rattaché à une entreprise) ==========
@Controller('subscriptions')
export class CurrentSubscriptionController {
  constructor(private readonly subs: SubscriptionsService) {}

  @AuthenticatedOnly() @Get('current')
  current(@Ctx() ctx: AuthContext) {
    if (!ctx.companyId) throw new BadRequestException({ code: 'TENANT_REQUIRED', message: 'Sélectionnez une entreprise' });
    return this.subs.current(ctx.companyId);
  }
}
