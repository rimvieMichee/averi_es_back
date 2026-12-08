import { Module, OnModuleInit } from '@nestjs/common';
import { ContractsModule } from '../contracts/contracts.module.js';
import { CompaniesService } from './companies.service.js';
import { PasswordService } from '../auth/password.service.js';
import { DashboardService } from './dashboard.service.js';
import { PlansService } from './plans.service.js';
import { CurrentSubscriptionController, PlatformController } from './platform.controller.js';
import { SchedulerService } from './scheduler.service.js';
import { SubscriptionsService } from './subscriptions.service.js';

@Module({
  imports: [ContractsModule],
  controllers: [PlatformController, CurrentSubscriptionController],
  providers: [PasswordService, CompaniesService, PlansService, SubscriptionsService, DashboardService, SchedulerService],
  exports: [SubscriptionsService],
})
export class PlatformModule implements OnModuleInit {
  constructor(private readonly companies: CompaniesService) {}

  async onModuleInit() {
    await this.companies.ensurePermissionCatalog();
  }
}
