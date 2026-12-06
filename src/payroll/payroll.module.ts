import { Module } from '@nestjs/common';
import { PayrollController, PayrollRulesController } from './payroll.controller.js';
import { PayrollService } from './payroll.service.js';
import { WorkflowService } from './workflow.service.js';

@Module({ controllers: [PayrollController, PayrollRulesController], providers: [PayrollService, WorkflowService], exports: [PayrollService, WorkflowService] })
export class PayrollModule {}
