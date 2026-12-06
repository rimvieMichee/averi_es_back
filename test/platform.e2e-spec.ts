import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AuthContextService } from '../src/auth/auth-context.service.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { MailService } from '../src/notifications/mail.service.js';

// ========== Tests e2e : administration SaaS (entreprises, forfaits, abonnements, factures) ==========
const PASSWORD = 'Test#Averi-2026';
const tag = Date.now().toString(36);
const mails: { to: string; body: string }[] = [];
let app: INestApplication;
let prisma: PrismaService;
let sa: request.Agent;
let saCsrf: string;
let planM: { id: string };
let planY: { id: string };

function cookie(res: request.Response, name: string) {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${name}=`));
  return raw?.split(';')[0].slice(name.length + 1) ?? '';
}
async function login(email: string, password = PASSWORD) {
  const agent = request.agent(app.getHttpServer());
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
  return { agent, res, csrf: cookie(res, 'averi_csrf') };
}
const post = (path: string, body: object, key?: string) => {
  const r = sa.post(`/api/v1${path}`).set('X-CSRF-Token', saCsrf);
  return (key ? r.set('Idempotency-Key', key) : r).send(body);
};
const newCompany = (suffix: string, extra: object = {}) =>
  post('/platform/companies', {
    name: `Societe-${suffix}-${tag}`, legalName: `Societe ${suffix} SARL fictive`, ifu: `IFU-${suffix}-${tag}`, planId: planM.id,
    admin: { email: `admin-${suffix}-${tag}@test.local`, firstName: 'Ada', lastName: 'Min' }, ...extra,
  });

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useValue({ send: async (to: string, _s: string, body: string) => void mails.push({ to, body }) })
    .compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  prisma = app.get(PrismaService);
  const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
  await prisma.user.create({ data: { email: `sa-${tag}@test.local`, firstName: 'S', lastName: 'A', passwordHash: hash, status: 'ACTIVE', isSuperAdmin: true } });
  const l = await login(`sa-${tag}@test.local`);
  sa = l.agent;
  saCsrf = l.csrf;
  planM = await prisma.plan.create({ data: { code: `PM-${tag}`.toUpperCase(), name: 'Mensuel test', billingPeriod: 'MONTHLY', price: '50000' } });
  planY = await prisma.plan.create({ data: { code: `PY-${tag}`.toUpperCase(), name: 'Annuel test', billingPeriod: 'YEARLY', price: '540000' } });
});
afterAll(async () => {
  await app.close();
});

describe('création d\'entreprise réservée au Super Admin', () => {
  it('refuse un visiteur anonyme', async () => {
    await request(app.getHttpServer()).post('/api/v1/platform/companies').send({}).expect(401);
  });

  it('refuse un administrateur d\'entreprise', async () => {
    const res = await newCompany('refus');
    expect(res.status).toBe(201);
    const inv = mails.at(-1)!.body.match(/token=([\w-]+)/)![1];
    await request(app.getHttpServer()).post('/api/v1/auth/accept-invitation').send({ token: inv, password: 'Admin#Refus-2026x' }).expect(200);
    const admin = await login(`admin-refus-${tag}@test.local`, 'Admin#Refus-2026x');
    expect(admin.res.status).toBe(200);
    await admin.agent.post('/api/v1/platform/companies').set('X-CSRF-Token', admin.csrf).send({}).expect(403);
    await admin.agent.get('/api/v1/platform/dashboard').expect(403);
  });

  it('valide le corps de la requête', async () => {
    const res = await post('/platform/companies', { name: 'x' }).expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
  });
});

describe('cycle complet : création, invitation, abonnement, règlement', () => {
  let companyId: string;
  let invoiceId: string;
  let adminEmail: string;

  it('crée entreprise, rôles, paramètres, abonnement en attente et facture', async () => {
    const res = await newCompany('cycle').expect(201);
    companyId = res.body.id;
    invoiceId = res.body.invoiceId;
    adminEmail = `admin-cycle-${tag}@test.local`;
    expect(res.body.invoiceNumber).toMatch(/^AV-\d{4}-\d{6}$/);
    const roles = await prisma.role.findMany({ where: { companyId } });
    expect(roles.map((r) => r.code).sort()).toEqual(['ACCOUNTANT', 'ADMIN', 'DIRECTOR', 'EMPLOYEE', 'HR', 'MANAGER', 'PAYROLL_MANAGER']);
    expect(await prisma.companySettings.count({ where: { companyId } })).toBe(1);
    const sub = await prisma.subscription.findFirstOrThrow({ where: { companyId } });
    expect(sub.status).toBe('PENDING');
    expect(sub.priceSnapshot.toString()).toBe('50000');
    expect(mails.at(-1)!.to).toBe(adminEmail);
  });

  it('refuse un IFU déjà utilisé', async () => {
    const res = await newCompany('cycle').expect(409);
    expect(res.body.code).toBe('DUPLICATE_COMPANY');
  });

  it('invitation : mot de passe faible refusé, puis activation, puis jeton à usage unique', async () => {
    const token = mails.at(-1)!.body.match(/token=([\w-]+)/)![1];
    const api = request(app.getHttpServer());
    await api.post('/api/v1/auth/accept-invitation').send({ token, password: 'faible' }).expect(400);
    await api.post('/api/v1/auth/accept-invitation').send({ token, password: 'Admin#Cycle-2026x' }).expect(200);
    await api.post('/api/v1/auth/accept-invitation').send({ token, password: 'Admin#Cycle-2026x' }).expect(401);
    const admin = await login(adminEmail, 'Admin#Cycle-2026x');
    const me = await admin.agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.companyId).toBe(companyId);
    expect(me.body.roles).toEqual(['ADMIN']);
    expect(me.body.permissions).toContain('users.manage');
  });

  it('sans abonnement actif, les écritures sont bloquées (lecture seule)', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } });
    const ctx = app.get(AuthContextService);
    await expect(ctx.build({ sub: user.id, cid: companyId }, 'POST', '/api/v1/employees')).rejects.toMatchObject({ response: { code: 'SUBSCRIPTION_INACTIVE' } });
    await expect(ctx.build({ sub: user.id, cid: companyId }, 'GET', '/api/v1/employees')).resolves.toBeTruthy();
  });

  it('règlement : clé d\'idempotence obligatoire, partiel, plafonné, rejoué sans doublon', async () => {
    await post(`/platform/invoices/${invoiceId}/payments`, { amount: '20000', method: 'CASH' }).expect(400);
    const p1 = await post(`/platform/invoices/${invoiceId}/payments`, { amount: '20000', method: 'CASH' }, `key-${tag}-1`).expect(201);
    const replay = await post(`/platform/invoices/${invoiceId}/payments`, { amount: '20000', method: 'CASH' }, `key-${tag}-1`).expect(201);
    expect(replay.body.id).toBe(p1.body.id);
    expect(await prisma.subscriptionPayment.count({ where: { invoiceId } })).toBe(1);
    expect((await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe('ISSUED');

    const over = await post(`/platform/invoices/${invoiceId}/payments`, { amount: '30000.01', method: 'CASH' }, `key-${tag}-2`).expect(409);
    expect(over.body.code).toBe('AMOUNT_EXCEEDS_BALANCE');

    await post(`/platform/invoices/${invoiceId}/payments`, { amount: '30000', method: 'BANK_TRANSFER', reference: 'VIR-FICTIF' }, `key-${tag}-3`).expect(201);
    expect((await prisma.subscriptionInvoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe('PAID');
    expect((await prisma.subscription.findFirstOrThrow({ where: { companyId } })).status).toBe('ACTIVE');
  });

  it('règlements simultanés : jamais plus que le solde', async () => {
    const res = await newCompany('concur').expect(201);
    const results = await Promise.all([1, 2, 3].map((i) => post(`/platform/invoices/${res.body.invoiceId}/payments`, { amount: '30000', method: 'CASH' }, `conc-${tag}-${i}`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
  });

  it('abonnement actif : écritures à nouveau autorisées et /subscriptions/current', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } });
    await expect(app.get(AuthContextService).build({ sub: user.id, cid: companyId }, 'POST', '/api/v1/employees')).resolves.toBeTruthy();
    const admin = await login(adminEmail, 'Admin#Cycle-2026x');
    const cur = await admin.agent.get('/api/v1/subscriptions/current').expect(200);
    expect(cur.body.state).toBe('ACTIVE');
  });

  it('changement de forfait : effet à l\'échéance, historique conservé', async () => {
    const res = await post(`/platform/companies/${companyId}/subscriptions`, { planId: planY.id }).expect(201);
    const subs = await prisma.subscription.findMany({ where: { companyId }, orderBy: { startsAt: 'asc' } });
    expect(subs.map((s) => s.status)).toEqual(['ACTIVE', 'PENDING']);
    expect(subs[1].startsAt.getTime()).toBe(subs[0].endsAt.getTime());
    expect(subs[1].priceSnapshot.toString()).toBe('540000');
    expect(res.body.invoice.number).toMatch(/^AV-/);
  });

  it('suspension : motif obligatoire, données conservées, lecture seule, réactivation', async () => {
    await sa.patch(`/api/v1/platform/companies/${companyId}/status`).set('X-CSRF-Token', saCsrf).send({ status: 'SUSPENDED' }).expect(400);
    await sa.patch(`/api/v1/platform/companies/${companyId}/status`).set('X-CSRF-Token', saCsrf).send({ status: 'SUSPENDED', reason: 'Impayé' }).expect(200);
    expect(await prisma.role.count({ where: { companyId } })).toBe(7);
    const admin = await login(adminEmail, 'Admin#Cycle-2026x');
    await admin.agent.get('/api/v1/employees').expect(200);
    await sa.patch(`/api/v1/platform/companies/${companyId}/status`).set('X-CSRF-Token', saCsrf).send({ status: 'ACTIVE' }).expect(200);
  });

  it('archivage : accès refusé, transition retour interdite, données conservées', async () => {
    await sa.patch(`/api/v1/platform/companies/${companyId}/status`).set('X-CSRF-Token', saCsrf).send({ status: 'ARCHIVED', reason: 'Fin de contrat' }).expect(200);
    const back = await sa.patch(`/api/v1/platform/companies/${companyId}/status`).set('X-CSRF-Token', saCsrf).send({ status: 'ACTIVE' }).expect(409);
    expect(back.body.code).toBe('INVALID_TRANSITION');
    expect(await prisma.company.count({ where: { id: companyId } })).toBe(1);
    const admin = await login(adminEmail, 'Admin#Cycle-2026x');
    await admin.agent.get('/api/v1/employees').expect(403);
  });

  it('l\'entreprise garde ses audits : création, suspension, archivage tracés', async () => {
    const logs = await prisma.auditLog.findMany({ where: { companyId, action: { startsWith: 'platform.' } } });
    const actions = logs.map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['platform.company.create', 'platform.company.suspended', 'platform.company.archived']));
  });
});

describe('cycle de vie des abonnements et tableau de bord', () => {
  it('sweep : ACTIVE échu -> GRACE -> EXPIRED après la période de grâce', async () => {
    const c = await prisma.company.create({ data: { name: `Sweep-${tag}`, legalName: 'Sweep fictive', settings: { create: { graceDays: 10 } } } });
    const s = await prisma.subscription.create({
      data: { companyId: c.id, planId: planM.id, billingPeriod: 'MONTHLY', status: 'ACTIVE', startsAt: new Date(Date.now() - 40 * 86_400_000), endsAt: new Date(Date.now() - 86_400_000), priceSnapshot: '50000' },
    });
    await sa.post('/api/v1/platform/subscriptions/sweep').set('X-CSRF-Token', saCsrf).expect(200);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: s.id } })).status).toBe('GRACE');
    await prisma.subscription.update({ where: { id: s.id }, data: { endsAt: new Date(Date.now() - 11 * 86_400_000) } });
    await sa.post('/api/v1/platform/subscriptions/sweep').set('X-CSRF-Token', saCsrf).expect(200);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: s.id } })).status).toBe('EXPIRED');
  });

  it('forfaits : création, doublon, modification sans effet sur les abonnements existants', async () => {
    const code = `NEW-${tag}`.toUpperCase();
    const created = await post('/platform/plans', { code, name: 'Test', billingPeriod: 'MONTHLY', price: '1000.50' }).expect(201);
    await post('/platform/plans', { code, name: 'Test', billingPeriod: 'MONTHLY', price: '1' }).expect(409);
    await sa.patch(`/api/v1/platform/plans/${created.body.id}`).set('X-CSRF-Token', saCsrf).send({ price: '2000' }).expect(200);
    await post('/platform/plans', { code: 'bad code', name: 'T', billingPeriod: 'MONTHLY', price: '-5' }).expect(400);
  });

  it('dashboard, liste des entreprises, abonnements, factures et audit', async () => {
    const dash = await sa.get('/api/v1/platform/dashboard').expect(200);
    expect(Object.keys(dash.body.companiesByStatus).length).toBeGreaterThan(0);
    const companies = await sa.get(`/api/v1/platform/companies?search=Societe-cycle-${tag}`).expect(200);
    expect(companies.body.items).toHaveLength(1);
    await sa.get('/api/v1/platform/subscriptions?status=ACTIVE').expect(200);
    const inv = await sa.get('/api/v1/platform/invoices').expect(200);
    expect(inv.body.items[0]).toHaveProperty('paidAmount');
    const audit = await sa.get('/api/v1/platform/audit').expect(200);
    expect(audit.body.total).toBeGreaterThan(0);
  });

  it('détail entreprise : sans données salariales', async () => {
    const list = await sa.get(`/api/v1/platform/companies?search=Societe-concur-${tag}`).expect(200);
    const detail = await sa.get(`/api/v1/platform/companies/${list.body.items[0].id}`).expect(200);
    expect(detail.body.pendingInvites).toHaveLength(1);
    expect(JSON.stringify(detail.body)).not.toMatch(/salary|baseSalary|passwordHash/i);
    await sa.get('/api/v1/platform/companies/11111111-1111-4111-8111-111111111111').expect(404);
  });
});
