import { Module, OnModuleInit } from '@nestjs/common';
import { CompaniesService } from './companies.service.js';
import { DashboardService } from './dashboard.service.js';
import { PlansService } from './plans.service.js';
import { CurrentSubscriptionController, PlatformController } from './platform.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';

@Module({
  controllers: [PlatformController, CurrentSubscriptionController],
  providers: [CompaniesService, PlansService, SubscriptionsService, DashboardService],
  exports: [SubscriptionsService],
})
export class PlatformModule implements OnModuleInit {
  constructor(private readonly companies: CompaniesService) {}

  async onModuleInit() {
    await this.companies.ensurePermissionCatalog();
  }
}
