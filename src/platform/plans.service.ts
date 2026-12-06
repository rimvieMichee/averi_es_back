import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { CreatePlanDto, UpdatePlanDto } from './dto/platform.dto.js';

@Injectable()
export class PlansService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  list() {
    return this.prisma.plan.findMany({ orderBy: [{ billingPeriod: 'asc' }, { price: 'asc' }] });
  }

  async create(actor: AuthContext, dto: CreatePlanDto) {
    try {
      const plan = await this.prisma.plan.create({ data: { ...dto, limits: (dto.limits ?? {}) as Prisma.InputJsonValue } });
      await this.audit.log({ actorId: actor.userId, action: 'platform.plan.create', resourceType: 'Plan', resourceId: plan.id, metadata: { code: plan.code } });
      return plan;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException({ code: 'DUPLICATE_PLAN', message: 'Ce code de forfait existe déjà' });
      throw e;
    }
  }

  async update(actor: AuthContext, id: string, dto: UpdatePlanDto) {
    try {
      const plan = await this.prisma.plan.update({ where: { id }, data: { ...dto, limits: dto.limits as Prisma.InputJsonValue | undefined } });
      await this.audit.log({ actorId: actor.userId, action: 'platform.plan.update', resourceType: 'Plan', resourceId: id, metadata: { fields: Object.keys(dto) } });
      return plan;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') throw new NotFoundException({ code: 'NOT_FOUND', message: 'Ressource introuvable' });
      throw e;
    }
  }
}
