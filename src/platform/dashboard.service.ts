import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { paged } from '../common/pagination/page.js';
import type { AuditQuery } from './dto/platform.dto.js';
import { addDays } from './billing.util.js';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  // ========== SA-02 : indicateurs globaux de la plateforme ==========
  async overview() {
    const now = new Date();
    const [companies, subs, invoiced, collected, expiring, recent] = await Promise.all([
      this.prisma.company.groupBy({ by: ['status'], _count: true }),
      this.prisma.subscription.groupBy({ by: ['status'], _count: true }),
      this.prisma.subscriptionInvoice.aggregate({ where: { status: { in: ['ISSUED', 'PAID'] } }, _sum: { amount: true } }),
      this.prisma.subscriptionPayment.aggregate({ _sum: { amount: true } }),
      this.prisma.subscription.findMany({
        where: { status: 'ACTIVE', endsAt: { gte: now, lte: addDays(now, 30) } },
        select: { id: true, endsAt: true, company: { select: { id: true, name: true } } }, orderBy: { endsAt: 'asc' }, take: 10,
      }),
      this.prisma.auditLog.findMany({ where: { action: { startsWith: 'platform.' } }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, action: true, resourceType: true, resourceId: true, createdAt: true } }),
    ]);
    const count = (rows: { status: string; _count: number }[]) => Object.fromEntries(rows.map((r) => [r.status, r._count]));
    return {
      companiesByStatus: count(companies),
      subscriptionsByStatus: count(subs),
      invoicedAmount: invoiced._sum.amount ?? new Prisma.Decimal(0),
      collectedAmount: collected._sum.amount ?? new Prisma.Decimal(0),
      expiringSoon: expiring,
      recentOperations: recent,
    };
  }

  // ========== Audit plateforme : opérations sur entreprises, forfaits, abonnements ==========
  async audit(q: AuditQuery) {
    const where: Prisma.AuditLogWhereInput = {
      OR: [{ action: { startsWith: 'platform.' } }, { companyId: null }],
      ...(q.action ? { action: { contains: q.action } } : {}),
      ...(q.companyId ? { companyId: q.companyId } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paged(items, total, q, { action: q.action, companyId: q.companyId });
  }
}
