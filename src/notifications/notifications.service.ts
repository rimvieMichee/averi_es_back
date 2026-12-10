import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { addDaysUTC, today } from '../common/dates.js';
import { notFound } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';

type NotifType = 'CONTRACT_EXPIRING' | 'PAYROLL_TO_APPROVE' | 'PAYROLL_REJECTED' | 'PAYSLIP_AVAILABLE' | 'SUBSCRIPTION_DUE' | 'PAYOUT_TO_VALIDATE' | 'PAYOUT_DECIDED';

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService, private readonly realtime: RealtimeService) {}

  // ========== Création idempotente : la clé de déduplication empêche tout doublon lors d'un rejeu ==========
  async notify(companyId: string, userIds: string[], type: NotifType, title: string, body: string | null, dedupBase: string) {
    let created = 0;
    for (const userId of [...new Set(userIds)]) {
      try {
        await this.prisma.notification.create({ data: { companyId, userId, type, title, body, dedupKey: `${dedupBase}:${userId}` } });
        created++;
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    // ========== Temps réel : les destinataires rafraîchissent leurs compteurs ==========
    if (created > 0) this.realtime.toUsers(userIds);
    return created;
  }

  // ========== Utilisateurs d'une entreprise détenant une permission ==========
  async usersWith(companyId: string, permission: string): Promise<string[]> {
    const ms = await this.prisma.companyMembership.findMany({
      where: { companyId, status: 'ACTIVE', roles: { some: { role: { permissions: { some: { permission: { code: permission } } } } } } },
      select: { userId: true },
    });
    return ms.map((m) => m.userId);
  }

  // ========== Alertes d'expiration de contrat (fenêtre = contractAlertDays de l'entreprise) ==========
  async generateContractAlerts(now = today()) {
    const companies = await this.prisma.company.findMany({ where: { status: 'ACTIVE' }, select: { id: true, settings: { select: { contractAlertDays: true } } } });
    let created = 0;
    for (const c of companies) {
      const days = c.settings?.contractAlertDays ?? 30;
      const contracts = await this.prisma.employmentContract.findMany({
        where: { companyId: c.id, status: 'ACTIVE', endDate: { gte: now, lte: addDaysUTC(now, days) } },
        include: { employee: { select: { firstName: true, lastName: true, employeeNumber: true } } },
      });
      if (contracts.length === 0) continue;
      const recipients = await this.usersWith(c.id, 'contracts.manage');
      for (const k of contracts) {
        created += await this.notify(c.id, recipients, 'CONTRACT_EXPIRING', 'Contrat bientôt à échéance', `${k.employee.firstName} ${k.employee.lastName} (${k.employee.employeeNumber}) : fin le ${k.endDate!.toISOString().slice(0, 10)}`, `contract:${k.id}:${k.endDate!.toISOString().slice(0, 10)}`);
      }
    }
    return created;
  }

  async mine(ctx: AuthContext, q: PageQuery & { unread?: string }) {
    const where = { companyId: ctx.companyId!, userId: ctx.userId, ...(q.unread === 'true' ? { readAt: null } : {}) };
    const [items, total, unread] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: { id: true, type: true, title: true, body: true, readAt: true, createdAt: true } }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { companyId: ctx.companyId!, userId: ctx.userId, readAt: null } }),
    ]);
    return { ...paged(items, total, q, {}), unread };
  }

  async markRead(ctx: AuthContext, id: string) {
    const r = await this.prisma.notification.updateMany({ where: { id, companyId: ctx.companyId!, userId: ctx.userId, readAt: null }, data: { readAt: new Date() } });
    if (r.count === 0 && !(await this.prisma.notification.findFirst({ where: { id, companyId: ctx.companyId!, userId: ctx.userId } }))) throw notFound();
    return { ok: true };
  }
}
