import { Module } from '@nestjs/common';
import { PayrollController, PayrollRulesController } from './payroll.controller.js';
import { PayrollService } from './payroll.service.js';

@Module({ controllers: [PayrollController, PayrollRulesController], providers: [PayrollService], exports: [PayrollService] })
export class PayrollModule {}
