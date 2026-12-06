import { Body, Controller, Get, Patch, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { notFound } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../database/prisma.service.js';

class UpdateSettingsDto {
  @IsOptional() @IsString() @Matches(/^[A-Za-z_]+\/[A-Za-z_]+$/) timezone?: string;
  @IsOptional() @IsString() @Matches(/^[a-z]{2}-[A-Z]{2}$/) locale?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) fiscalYearStartMonth?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(31) payDayOfMonth?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) contractAlertDays?: number;
  // ========== Exception explicite à la séparation des tâches (petites entreprises), toujours tracée ==========
  @IsOptional() @IsBoolean() allowSelfApprovalException?: boolean;
}
class UpdateProfileDto {
  @IsOptional() @IsString() @MaxLength(150) name?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsString() @MaxLength(30) contactPhone?: string;
  @IsOptional() @IsString() @MaxLength(254) contactEmail?: string;
}
class AuditListQuery extends PageQuery {
  @IsOptional() @IsUUID() actorId?: string;
  @IsOptional() @IsString() @MaxLength(100) action?: string;
  @IsOptional() @IsString() @MaxLength(100) resourceType?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}

// ========== TR-02 paramètres entreprise et TR-03 audit de l'entreprise ==========
@Controller()
export class CompanyController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @RequirePermissions(P.COMPANY_SETTINGS_MANAGE) @Get('company/settings')
  async settings(@Ctx() c: AuthContext) {
    const company = await this.prisma.company.findUnique({ where: { id: c.companyId! }, include: { settings: true } });
    if (!company) throw notFound();
    const { settings, ...profile } = company;
    return { profile: { id: profile.id, name: profile.name, legalName: profile.legalName, ifu: profile.ifu, cnssNumber: profile.cnssNumber, address: profile.address, contactEmail: profile.contactEmail, contactPhone: profile.contactPhone, status: profile.status }, settings };
  }

  @RequirePermissions(P.COMPANY_SETTINGS_MANAGE) @Patch('company/settings')
  async updateSettings(@Ctx() c: AuthContext, @Body() d: UpdateSettingsDto) {
    const s = await this.prisma.companySettings.update({ where: { companyId: c.companyId! }, data: d });
    await this.audit.log({ actorId: c.userId, companyId: c.companyId, action: 'company.settings.update', resourceType: 'CompanySettings', resourceId: c.companyId, metadata: d as Record<string, unknown> });
    return s;
  }

  // ========== Identité légale (raison sociale, IFU, CNSS) : modifiable uniquement par la plateforme ==========
  @RequirePermissions(P.COMPANY_SETTINGS_MANAGE) @Patch('company/profile')
  async updateProfile(@Ctx() c: AuthContext, @Body() d: UpdateProfileDto) {
    const u = await this.prisma.company.update({ where: { id: c.companyId! }, data: d });
    await this.audit.log({ actorId: c.userId, companyId: c.companyId, action: 'company.profile.update', resourceType: 'Company', resourceId: c.companyId, metadata: { fields: Object.keys(d) } });
    return { id: u.id, name: u.name, address: u.address, contactEmail: u.contactEmail, contactPhone: u.contactPhone };
  }

  @RequirePermissions(P.AUDIT_READ) @Get('audit')
  async auditList(@Ctx() c: AuthContext, @Query() q: AuditListQuery) {
    const where = {
      companyId: c.companyId!,
      ...(q.actorId ? { actorId: q.actorId } : {}), ...(q.action ? { action: { contains: q.action } } : {}), ...(q.resourceType ? { resourceType: q.resourceType } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paged(items, total, q, { actorId: q.actorId, action: q.action, resourceType: q.resourceType });
  }
}
