import { Module } from '@nestjs/common';
import { PayslipsModule } from '../payslips/payslips.module.js';
import { StorageService } from '../storage/storage.service.js';
import { CorrectionAdminController, MeController } from './me.controller.js';
import { MeService } from './me.service.js';

@Module({ imports: [PayslipsModule], controllers: [MeController, CorrectionAdminController], providers: [MeService, StorageService] })
export class MeModule {}
