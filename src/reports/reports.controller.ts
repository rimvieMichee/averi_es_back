import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { AuditService } from '../audit/audit.service.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
export class ReportsController {
  constructor(private readonly r: ReportsService, private readonly audit: AuditService) {}
  @RequirePermissions(P.REPORTS_READ) @Get('dashboard') dashboard(@Ctx() c: AuthContext) { return this.r.dashboard(c); }
  @RequirePermissions(P.REPORTS_READ) @Get('payroll-mass') mass(@Ctx() c: AuthContext) { return this.r.payrollMassByPeriod(c); }
  // ========== Exports CSV audités ; les exports de paie exigent aussi payroll.read ==========
  @RequirePermissions(P.REPORTS_READ, P.EMPLOYEES_READ) @Get('employees.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="employes.csv"')
  async employees(@Ctx() c: AuthContext) { await this.audit.log({ actorId: c.userId, companyId: c.companyId, action: 'export.employees', resourceType: 'Report' }); return this.r.employeesCsv(c); }
  @RequirePermissions(P.REPORTS_READ, P.PAYROLL_READ) @Get('payroll/:periodId.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="paie.csv"')
  async payroll(@Ctx() c: AuthContext, @Param('periodId', ParseUUIDPipe) id: string) { await this.audit.log({ actorId: c.userId, companyId: c.companyId, action: 'export.payroll', resourceType: 'Report', resourceId: id }); return this.r.payrollCsv(c, id); }
}
