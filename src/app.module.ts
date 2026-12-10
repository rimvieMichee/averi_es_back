import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AuthGuard } from './common/guards/auth.guard.js';
import { PermissionsGuard } from './common/guards/permissions.guard.js';
import { validateEnv } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { CompanyController } from './company/company.controller.js';
import { ContractsModule } from './contracts/contracts.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { EmployeesModule } from './employees/employees.module.js';
import { OrganizationModule } from './organization/organization.module.js';
import { CompensationModule } from './compensation/compensation.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PayslipsModule } from './payslips/payslips.module.js';
import { MeModule } from './me/me.module.js';
import { MeetingsModule } from './meetings/meetings.module.js';
import { PayoutsModule } from './payouts/payouts.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { PayrollModule } from './payroll/payroll.module.js';
import { UsersModule } from './users/users.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PlatformModule } from './platform/platform.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    // ========== Limitation globale ; désactivée uniquement en environnement de test ==========
    ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 120 }], skipIf: () => process.env.NODE_ENV === 'test' }),
    DatabaseModule,
    AuditModule,
    NotificationsModule,
    AuthModule,
    PlatformModule,
    OrganizationModule,
    ContractsModule,
    EmployeesModule,
    DocumentsModule,
    UsersModule,
    CompensationModule,
    PayrollModule, PaymentsModule, PayslipsModule, MeModule, ReportsModule, MeetingsModule, PayoutsModule, RealtimeModule,
  ],
  controllers: [AppController, CompanyController],
  providers: [
    // ========== Ordre d'exécution : limitation, authentification (+CSRF, contexte), permissions ==========
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
