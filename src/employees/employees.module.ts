import { PasswordService } from '../auth/password.service.js';
import { Module } from '@nestjs/common';
import { ContractsModule } from '../contracts/contracts.module.js';
import { EmployeesController } from './employees.controller.js';
import { EmployeesService } from './employees.service.js';

@Module({ imports: [ContractsModule], controllers: [EmployeesController], providers: [PasswordService, EmployeesService], exports: [EmployeesService] })
export class EmployeesModule {}
