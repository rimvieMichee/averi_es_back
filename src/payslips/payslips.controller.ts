import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { IsOptional, IsUUID } from 'class-validator';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PageQuery } from '../common/pagination/page.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { PayslipsService } from './payslips.service.js';

class PayslipListQuery extends PageQuery { @IsOptional() @IsUUID() periodId?: string; @IsOptional() @IsUUID() employeeId?: string }

@Controller()
export class PayslipsController {
  constructor(private readonly svc: PayslipsService) {}
  @RequirePermissions(P.PAYSLIPS_MANAGE) @HttpCode(201) @Post('payroll/payrolls/:id/payslips')
  generate(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.svc.generate(c, id); }
  @RequirePermissions(P.PAYSLIPS_MANAGE) @HttpCode(200) @Post('payslips/:id/publish')
  publish(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.svc.publish(c, id); }
  @RequirePermissions(P.PAYSLIPS_READ) @Get('payslips') list(@Ctx() c: AuthContext, @Query() q: PayslipListQuery) { return this.svc.list(c, q); }
  @RequirePermissions(P.PAYSLIPS_READ) @Get('payslips/:id/download-url')
  url(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.svc.downloadUrl(c, id, { selfOnly: false }); }
}
