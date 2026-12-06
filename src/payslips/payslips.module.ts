import { Module } from '@nestjs/common';
import { StorageService } from '../storage/storage.service.js';
import { PayslipsController } from './payslips.controller.js';
import { PayslipsService } from './payslips.service.js';

@Module({ controllers: [PayslipsController], providers: [PayslipsService, StorageService], exports: [PayslipsService] })
export class PayslipsModule {}
