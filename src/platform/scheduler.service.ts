import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ContractsService } from '../contracts/contracts.service.js';
import type { AppEnv } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SubscriptionsService } from './subscriptions.service.js';

// ========== Tâches périodiques : cycle des abonnements, contrats échus, alertes ==========
// Verrou consultatif PostgreSQL : une seule instance exécute le cycle, même en déploiement multi-instances.
// Les tâches sont idempotentes (clés de déduplication) ; désactivées par défaut (ENABLE_SCHEDULER=true pour activer).
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Scheduler');
  private timer?: ReturnType<typeof setInterval>;
  private static readonly LOCK_KEY = 7_424_001;

  constructor(
    private readonly config: ConfigService<AppEnv, true>,
    private readonly prisma: PrismaService,
    private readonly subs: SubscriptionsService,
    private readonly contracts: ContractsService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.get('ENABLE_SCHEDULER', { infer: true })) return;
    this.timer = setInterval(() => void this.run(), 60 * 60 * 1000);
    this.timer.unref();
    void this.run();
  }
  onApplicationShutdown() { if (this.timer) clearInterval(this.timer); }

  // ========== Verrou de transaction : libéré automatiquement en fin de transaction, quelle que soit la connexion du pool ==========
  async run(): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${SchedulerService.LOCK_KEY}) AS ok`;
        if (!rows[0]?.ok) return false;
        const s = await this.subs.sweep();
        const expired = await this.contracts.expireDue();
        const alerts = await this.notifications.generateContractAlerts();
        this.log.log(`cycle terminé : ${JSON.stringify(s)} contrats échus=${JSON.stringify(expired)} alertes=${JSON.stringify(alerts)}`);
        return true;
      }, { timeout: 300_000 });
    } catch (e) {
      this.log.error(`échec du cycle : ${(e as Error).message}`);
      return false;
    }
  }
}
