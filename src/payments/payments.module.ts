import { Module } from '@nestjs/common';
import { StorageService } from '../storage/storage.service.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({ controllers: [PaymentsController], providers: [PaymentsService, StorageService], exports: [PaymentsService] })
export class PaymentsModule {}
