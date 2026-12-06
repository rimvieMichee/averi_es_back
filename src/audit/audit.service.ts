import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';

export interface AuditEvent {
  actorId?: string | null;
  companyId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  result?: 'SUCCESS' | 'FAILURE' | 'DENIED';
  ip?: string | null;
  metadata?: Record<string, unknown>;
}

// ========== Clés interdites dans les métadonnées d'audit (jamais de secret en clair) ==========
const FORBIDDEN = /pass|secret|token|hash|iban|account|card/i;

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(e: AuditEvent): Promise<void> {
    const metadata = Object.fromEntries(Object.entries(e.metadata ?? {}).filter(([k]) => !FORBIDDEN.test(k)));
    await this.prisma.auditLog.create({
      data: {
        actorId: e.actorId ?? null,
        companyId: e.companyId ?? null,
        action: e.action,
        resourceType: e.resourceType,
        resourceId: e.resourceId ?? null,
        result: e.result ?? 'SUCCESS',
        ip: e.ip ?? null,
        metadata: metadata as object,
      },
    });
  }
}
