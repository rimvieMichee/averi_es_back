import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    // ========== Connexion via l'adaptateur pg (Prisma 7) ==========
    // ========== DATABASE_SSL=true (Supabase) : connexion chiffrée ; sslmode retiré de l'URL pour que la configuration ssl ci-dessous fasse foi ==========
    const useSsl = process.env.DATABASE_SSL === 'true';
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.delete('sslmode');
    super({ adapter: new PrismaPg({ connectionString: url.toString(), ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}) }) });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
