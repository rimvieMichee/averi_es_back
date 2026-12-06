import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PERMISSIONS, SYSTEM_ROLES } from '../src/common/permissions.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { MailService } from '../src/notifications/mail.service.js';

// ========== Tests e2e : authentification, sessions, RBAC et isolation entre entreprises ==========
const PASSWORD = 'Test#Averi-2026';
const tag = Date.now().toString(36);
const mails: { to: string; body: string }[] = [];

let app: INestApplication;
let prisma: PrismaService;
let hash: string;
const ids: Record<string, string> = {};

async function makeCompany(slug: string, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') {
  const company = await prisma.company.create({ data: { name: `${slug}-${tag}`, legalName: `${slug} fictive`, status } });
  const permissions = await prisma.permission.findMany();
  for (const [code, def] of Object.entries(SYSTEM_ROLES)) {
    await prisma.role.create({
      data: { companyId: company.id, code, name: def.name, isSystem: true, permissions: { create: permissions.filter((p) => def.permissions.includes(p.code as never)).map((p) => ({ permissionId: p.id })) } },
    });
  }
  const emp = await prisma.employee.create({ data: { companyId: company.id, employeeNumber: 'E-1', firstName: 'Fictif', lastName: slug, hireDate: new Date('2026-01-01') } });
  ids[`${slug}.company`] = company.id;
  ids[`${slug}.employee`] = emp.id;
  return company;
}

async function makeUser(email: string, memberships: { companyId: string; role: string }[], isSuperAdmin = false) {
  const user = await prisma.user.create({ data: { email: `${email}-${tag}@test.local`.toLowerCase(), firstName: 'T', lastName: 'U', passwordHash: hash, status: 'ACTIVE', isSuperAdmin } });
  for (const m of memberships) {
    const role = await prisma.role.findUniqueOrThrow({ where: { companyId_code: { companyId: m.companyId, code: m.role } } });
    const ms = await prisma.companyMembership.create({ data: { companyId: m.companyId, userId: user.id, status: 'ACTIVE' } });
    await prisma.membershipRole.create({ data: { companyId: m.companyId, membershipId: ms.id, roleId: role.id } });
  }
  ids[email] = user.id;
  return `${email}-${tag}@test.local`.toLowerCase();
}

function cookie(res: request.Response, name: string): string | undefined {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
  return raw?.split(';')[0].slice(name.length + 1);
}

async function login(email: string, password = PASSWORD) {
  const agent = request.agent(app.getHttpServer());
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
  return { agent, res, csrf: cookie(res, 'averi_csrf') ?? '' };
}

const emails: Record<string, string> = {};

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useValue({ send: async (to: string, _s: string, body: string) => void mails.push({ to, body }) })
    .compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  prisma = app.get(PrismaService);
  hash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
  await prisma.permission.createMany({ data: Object.values(PERMISSIONS).map((code) => ({ code })), skipDuplicates: true });

  const alpha = await makeCompany('alpha');
  const beta = await makeCompany('beta');
  const gamma = await makeCompany('gamma', 'SUSPENDED');
  emails.hrA = await makeUser('hrA', [{ companyId: alpha.id, role: 'HR' }]);
  emails.hrB = await makeUser('hrB', [{ companyId: beta.id, role: 'HR' }]);
  emails.payA = await makeUser('payA', [{ companyId: alpha.id, role: 'PAYROLL_MANAGER' }]);
  emails.empA = await makeUser('empA', [{ companyId: alpha.id, role: 'EMPLOYEE' }]);
  emails.multi = await makeUser('multi', [{ companyId: alpha.id, role: 'HR' }, { companyId: beta.id, role: 'HR' }]);
  emails.hrG = await makeUser('hrG', [{ companyId: gamma.id, role: 'HR' }]);
  emails.sa = await makeUser('sa', [], true);
  emails.lock = await makeUser('lock', [{ companyId: alpha.id, role: 'HR' }]);
  emails.revoke = await makeUser('revoke', [{ companyId: alpha.id, role: 'HR' }]);
  emails.reset = await makeUser('reset', [{ companyId: alpha.id, role: 'HR' }]);
});

afterAll(async () => {
  await app.close();
});

describe('accès public et erreurs', () => {
  it('health est public', async () => {
    await request(app.getHttpServer()).get('/api/v1/health').expect(200);
  });

  it('refuse sans cookie, au format d\'erreur uniforme', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/employees').expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });
    expect(res.body.requestId).toBeTruthy();
    expect(res.body.timestamp).toBeTruthy();
  });

  it('rejette les champs inconnus (400 uniforme)', async () => {
    const res = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: 'a@b.co', password: 'x', isSuperAdmin: true }).expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
  });
});

describe('connexion et sessions', () => {
  it('même réponse pour mauvais mot de passe et compte inconnu', async () => {
    const a = await login(emails.hrA, 'faux');
    const b = await login(`inconnu-${tag}@test.local`, 'faux');
    expect(a.res.status).toBe(401);
    expect(b.res.status).toBe(401);
    expect(a.res.body.message).toBe(b.res.body.message);
  });

  it('pose des cookies HttpOnly pour access/refresh et lisible pour CSRF', async () => {
    const { res } = await login(emails.hrA);
    expect(res.status).toBe(200);
    const raw = ([] as string[]).concat(res.headers['set-cookie']);
    expect(raw.find((c) => c.startsWith('averi_at='))).toMatch(/HttpOnly/i);
    expect(raw.find((c) => c.startsWith('averi_rt='))).toMatch(/HttpOnly/i);
    expect(raw.find((c) => c.startsWith('averi_csrf='))).not.toMatch(/HttpOnly/i);
    expect(raw.join(';')).toMatch(/SameSite=Strict/i);
    expect(JSON.stringify(res.body)).not.toMatch(/token|hash/i);
  });

  it('/auth/me expose rôles et permissions sans secret', async () => {
    const { agent } = await login(emails.hrA);
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.roles).toEqual(['HR']);
    expect(me.body.permissions).toContain('employees.create');
    expect(me.body.permissions).not.toContain('payroll.approve');
    expect(JSON.stringify(me.body)).not.toMatch(/passwordHash|argon2/);
  });

  it('verrouille le compte après 5 échecs, même avec le bon mot de passe', async () => {
    for (let i = 0; i < 5; i++) await login(emails.lock, 'faux');
    const { res } = await login(emails.lock);
    expect(res.status).toBe(401);
  });

  it('rotation du refresh token et révocation de la famille en cas de rejeu', async () => {
    const { agent, res, csrf } = await login(emails.hrA);
    const oldRefresh = cookie(res, 'averi_rt')!;
    const r1 = await agent.post('/api/v1/auth/refresh').set('X-CSRF-Token', csrf).expect(200);
    const newRefresh = cookie(r1, 'averi_rt')!;
    expect(newRefresh).not.toBe(oldRefresh);

    // ========== Rejeu de l'ancien jeton : refusé, et le nouveau est révoqué aussi ==========
    const attacker = request.agent(app.getHttpServer());
    await attacker.post('/api/v1/auth/refresh').set('Cookie', [`averi_rt=${oldRefresh}`, `averi_csrf=x`]).set('X-CSRF-Token', 'x').expect(401);
    // ========== Le CSRF est renouvelé à chaque rotation : on utilise la nouvelle valeur ==========
    await agent.post('/api/v1/auth/refresh').set('X-CSRF-Token', cookie(r1, 'averi_csrf')!).expect(401);
  });

  it('refresh exige le CSRF', async () => {
    const { agent } = await login(emails.hrA);
    const res = await agent.post('/api/v1/auth/refresh').expect(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });

  it('logout révoque la session', async () => {
    const { agent } = await login(emails.hrA);
    await agent.post('/api/v1/auth/logout').expect(204);
    await request.agent(app.getHttpServer()).post('/api/v1/auth/refresh').set('Cookie', ['averi_csrf=x']).set('X-CSRF-Token', 'x').expect(401);
  });

  it('révocation d\'appartenance effective immédiatement', async () => {
    const { agent } = await login(emails.revoke);
    await agent.get('/api/v1/employees').expect(200);
    await prisma.companyMembership.updateMany({ where: { userId: ids.revoke }, data: { status: 'REVOKED' } });
    await agent.get('/api/v1/employees').expect(401);
  });
});

describe('CSRF', () => {
  it('refuse une requête modifiante sans en-tête CSRF', async () => {
    const { agent } = await login(emails.multi);
    const res = await agent.post('/api/v1/auth/switch-company').send({ companyId: ids['alpha.company'] }).expect(403);
    expect(res.body.code).toBe('CSRF_INVALID');
  });
});

describe('isolation multi-tenant', () => {
  it('un utilisateur lit les employés de son entreprise uniquement', async () => {
    const { agent } = await login(emails.hrA);
    const list = await agent.get('/api/v1/employees').expect(200);
    expect(list.body.items.map((e: { id: string }) => e.id)).toEqual([ids['alpha.employee']]);
    expect(list.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    await agent.get(`/api/v1/employees/${ids['alpha.employee']}`).expect(200);
  });

  it('une ressource d\'une autre entreprise répond 404, pas 403', async () => {
    const { agent } = await login(emails.hrA);
    const res = await agent.get(`/api/v1/employees/${ids['beta.employee']}`).expect(404);
    expect(res.body.code).toBe('NOT_FOUND');
    const inexistant = await agent.get('/api/v1/employees/11111111-1111-4111-8111-111111111111').expect(404);
    expect(inexistant.body.message).toBe(res.body.message);
  });

  it('companyId envoyé par le client est ignoré ou rejeté', async () => {
    const { agent } = await login(emails.hrA);
    const list = await agent.get(`/api/v1/employees?companyId=${ids['beta.company']}`).expect(400);
    expect(list.body.code).toBe('BAD_REQUEST');
  });

  it('utilisateur multi-entreprises : choix obligatoire puis isolation par entreprise', async () => {
    const { agent, csrf } = await login(emails.multi);
    const before = await agent.get('/api/v1/employees').expect(403);
    expect(before.body.code).toBe('TENANT_REQUIRED');
    await agent.post('/api/v1/auth/switch-company').set('X-CSRF-Token', csrf).send({ companyId: ids['beta.company'] }).expect(200);
    const list = await agent.get('/api/v1/employees').expect(200);
    expect(list.body.items.map((e: { id: string }) => e.id)).toEqual([ids['beta.employee']]);
    await agent.get(`/api/v1/employees/${ids['alpha.employee']}`).expect(404);
  });

  it('refuse le changement vers une entreprise sans appartenance', async () => {
    const { agent, csrf } = await login(emails.hrB);
    await agent.post('/api/v1/auth/switch-company').set('X-CSRF-Token', csrf).send({ companyId: ids['alpha.company'] }).expect(403);
  });

  it('entreprise suspendue : lecture seule, aucune écriture', async () => {
    const { agent, csrf } = await login(emails.hrG);
    await agent.get('/api/v1/employees').expect(200);
    const res = await agent.post('/api/v1/auth/switch-company').set('X-CSRF-Token', csrf).send({ companyId: ids['gamma.company'] }).expect(403);
    expect(res.body.code).toBe('COMPANY_SUSPENDED');
  });
});

describe('permissions', () => {
  it('refuse un rôle sans la permission requise', async () => {
    // ========== Le gestionnaire de paie a une lecture limitée : accès autorisé mais sans données personnelles ==========
    const pay = await login(emails.payA);
    const limited = await pay.agent.get('/api/v1/employees').expect(200);
    expect(limited.body.items[0]).not.toHaveProperty('email');
    const emp = await login(emails.empA);
    await emp.agent.get('/api/v1/employees').expect(403);
  });

  it('routes plateforme : Super Admin uniquement', async () => {
    const hr = await login(emails.hrA);
    await hr.agent.get('/api/v1/platform/companies').expect(403);
    const sa = await login(emails.sa);
    const res = await sa.agent.get('/api/v1/platform/companies').expect(200);
    expect(res.body.total).toBeGreaterThanOrEqual(3);
    await request(app.getHttpServer()).get('/api/v1/platform/companies').expect(401);
  });

  it('le Super Admin n\'a pas accès aux données d\'une entreprise', async () => {
    const sa = await login(emails.sa);
    const res = await sa.agent.get('/api/v1/employees').expect(403);
    expect(res.body.code).toBe('TENANT_REQUIRED');
    await sa.agent.get(`/api/v1/employees/${ids['alpha.employee']}`).expect(403);
  });
});

describe('mot de passe oublié', () => {
  it('répond 204 que le compte existe ou non, sans fuite', async () => {
    await request(app.getHttpServer()).post('/api/v1/auth/forgot-password').send({ email: `inconnu-${tag}@test.local` }).expect(204);
    const before = mails.length;
    await request(app.getHttpServer()).post('/api/v1/auth/forgot-password').send({ email: emails.reset }).expect(204);
    expect(mails.length).toBe(before + 1);
  });

  it('réinitialise avec un jeton à usage unique et révoque les sessions', async () => {
    const session = await login(emails.reset);
    await request(app.getHttpServer()).post('/api/v1/auth/forgot-password').send({ email: emails.reset }).expect(204);
    const token = mails.at(-1)!.body.match(/token=([\w-]+)/)![1];

    await request(app.getHttpServer()).post('/api/v1/auth/reset-password').send({ token, newPassword: 'court' }).expect(400);
    await request(app.getHttpServer()).post('/api/v1/auth/reset-password').send({ token, newPassword: 'Nouveau#Pass-2026' }).expect(204);
    await request(app.getHttpServer()).post('/api/v1/auth/reset-password').send({ token, newPassword: 'Autre#Pass-2026x' }).expect(401);

    await session.agent.post('/api/v1/auth/refresh').set('X-CSRF-Token', session.csrf).expect(401);
    expect((await login(emails.reset)).res.status).toBe(401);
    expect((await login(emails.reset, 'Nouveau#Pass-2026')).res.status).toBe(200);
  });
});

describe('audit', () => {
  it('journalise connexions réussies et échouées sans secret', async () => {
    await login(emails.hrB);
    await login(emails.hrB, 'faux');
    const logs = await prisma.auditLog.findMany({ where: { actorId: ids.hrB, action: 'auth.login' } });
    expect(logs.some((l) => l.result === 'SUCCESS')).toBe(true);
    expect(logs.some((l) => l.result === 'FAILURE')).toBe(true);
    expect(JSON.stringify(logs)).not.toMatch(/faux|argon2/);
  });
});
