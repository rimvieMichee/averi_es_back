import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { PERMISSIONS, SYSTEM_ROLES } from '../../src/common/permissions.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { MailService } from '../../src/notifications/mail.service.js';

// ========== Outillage e2e partagé : application, société avec abonnement actif, utilisateurs, client HTTP avec CSRF ==========
export const PASSWORD = 'Test#Averi-2026';
export const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
export const mails: { to: string; body: string }[] = [];

export interface Harness { app: INestApplication; prisma: PrismaService }

export async function boot(): Promise<Harness> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useValue({ send: async (to: string, _s: string, body: string) => void mails.push({ to, body }) })
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  await prisma.permission.createMany({ data: Object.values(PERMISSIONS).map((code) => ({ code })), skipDuplicates: true });
  return { app, prisma };
}

export async function makeCompany(h: Harness, slug: string, opts: { subscription?: boolean; status?: 'ACTIVE' | 'SUSPENDED' } = {}) {
  const company = await h.prisma.company.create({ data: { name: `${slug}-${tag}`, legalName: `${slug} fictive`, status: opts.status ?? 'ACTIVE', settings: { create: {} } } });
  const permissions = await h.prisma.permission.findMany();
  for (const [code, def] of Object.entries(SYSTEM_ROLES)) {
    await h.prisma.role.create({
      data: { companyId: company.id, code, name: def.name, isSystem: true, permissions: { create: permissions.filter((p) => def.permissions.includes(p.code as never)).map((p) => ({ permissionId: p.id })) } },
    });
  }
  if (opts.subscription !== false) {
    const plan = await h.prisma.plan.upsert({ where: { code: 'TEST-HARNESS' }, update: {}, create: { code: 'TEST-HARNESS', name: 'Harness', billingPeriod: 'YEARLY', price: '1' } });
    await h.prisma.subscription.create({ data: { companyId: company.id, planId: plan.id, billingPeriod: 'YEARLY', status: 'ACTIVE', startsAt: new Date(Date.now() - 86_400_000), endsAt: new Date(Date.now() + 300 * 86_400_000), priceSnapshot: '1' } });
  }
  return company;
}

export async function makeUser(h: Harness, key: string, memberships: { companyId: string; role: string }[], isSuperAdmin = false) {
  const email = `${key}-${tag}@test.local`.toLowerCase();
  const user = await h.prisma.user.create({ data: { email, firstName: key, lastName: 'Test', passwordHash: await hashPw(), status: 'ACTIVE', isSuperAdmin } });
  for (const m of memberships) {
    const role = await h.prisma.role.findUniqueOrThrow({ where: { companyId_code: { companyId: m.companyId, code: m.role } } });
    const ms = await h.prisma.companyMembership.create({ data: { companyId: m.companyId, userId: user.id, status: 'ACTIVE' } });
    await h.prisma.membershipRole.create({ data: { companyId: m.companyId, membershipId: ms.id, roleId: role.id } });
  }
  return { id: user.id, email };
}

let cachedHash: string | undefined;
async function hashPw() {
  cachedHash ??= await argon2.hash(PASSWORD, { type: argon2.argon2id });
  return cachedHash;
}

export function cookie(res: request.Response, name: string) {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
  return raw?.split(';')[0].slice(name.length + 1) ?? '';
}

// ========== Client authentifié : cookies conservés, en-tête CSRF ajouté automatiquement ==========
export class Client {
  constructor(private readonly agent: request.Agent, public csrf: string) {}
  static async login(h: Harness, email: string, password = PASSWORD) {
    const agent = request.agent(h.app.getHttpServer());
    const res = await agent.post('/api/v1/auth/login').send({ email, password });
    if (res.status !== 200) throw new Error(`login ${email} -> ${res.status}`);
    return new Client(agent, cookie(res, 'averi_csrf'));
  }
  get(path: string) { return this.agent.get(`/api/v1${path}`); }
  post(path: string, body: object = {}, headers: Record<string, string> = {}) { return this.agent.post(`/api/v1${path}`).set('X-CSRF-Token', this.csrf).set(headers).send(body); }
  put(path: string, body: object = {}) { return this.agent.put(`/api/v1${path}`).set('X-CSRF-Token', this.csrf).send(body); }
  patch(path: string, body: object = {}) { return this.agent.patch(`/api/v1${path}`).set('X-CSRF-Token', this.csrf).send(body); }
  upload(path: string, file: Buffer, filename: string, fields: Record<string, string> = {}) {
    let r = this.agent.post(`/api/v1${path}`).set('X-CSRF-Token', this.csrf).attach('file', file, filename);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r;
  }
}

// ========== Mini fichiers valides pour les tests de dépôt ==========
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
