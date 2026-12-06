import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PageQuery } from '../common/pagination/page.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { MAX_FILE_BYTES } from '../storage/storage.service.js';
import { PaymentsService } from './payments.service.js';

class AllocationDto { @IsUUID() payrollId!: string; @Matches(/^\d{1,16}(\.\d{1,2})?$/) amount!: string }
class CreatePaymentDto {
  @IsIn(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE']) method!: 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE';
  @IsOptional() @IsISO8601() paidAt?: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => AllocationDto) allocations!: AllocationDto[];
}
class ReverseDto { @IsString() @MaxLength(300) reason!: string }
class PaymentListQuery extends PageQuery {
  @IsOptional() @IsIn(['PENDING', 'CONFIRMED', 'FAILED', 'CANCELLED', 'REVERSED']) status?: string;
  @IsOptional() @IsIn(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'CHEQUE']) method?: string;
  @IsOptional() @IsUUID() periodId?: string;
  @IsOptional() @IsUUID() employeeId?: string;
}

@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  // ========== Clé d'idempotence obligatoire ; création réservée à payments.create (comptable) ==========
  @RequirePermissions(P.PAYMENTS_CREATE) @HttpCode(201) @Post('payments')
  create(@Ctx() c: AuthContext, @Headers('idempotency-key') key: string | undefined, @Body() d: CreatePaymentDto) {
    if (!key || key.length < 8 || key.length > 100) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'En-tête Idempotency-Key obligatoire (8 à 100 caractères)' });
    return this.payments.create(c, key, d);
  }
  @RequirePermissions(P.PAYMENTS_READ) @Get('payments') list(@Ctx() c: AuthContext, @Query() q: PaymentListQuery) { return this.payments.list(c, q); }
  @RequirePermissions(P.PAYMENTS_CREATE) @HttpCode(200) @Post('payments/:id/reverse')
  reverse(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: ReverseDto) { return this.payments.reverse(c, id, d.reason); }
  @RequirePermissions(P.PAYMENTS_CREATE) @Post('payments/:id/proof')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
  proof(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: { originalname: string; size: number; buffer: Buffer } | undefined) { return this.payments.attachProof(c, id, file); }
  @RequirePermissions(P.PAYMENTS_READ) @Get('payments/:id/proof-url')
  proofUrl(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.payments.proofUrl(c, id); }
  @RequirePermissions(P.PAYMENTS_READ) @Get('payroll/periods/:id/dues')
  dues(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageQuery) { return this.payments.dues(c, id, q); }
}
