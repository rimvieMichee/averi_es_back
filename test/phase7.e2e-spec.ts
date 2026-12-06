import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { boot, Client, Harness, makeCompany, makeUser, tag } from './support/harness.js';

// ========== Tests e2e phase 7 : workflow, paiements, bulletins, espace employé (règles FICTIVES) ==========
let h: Harness;
let A: { id: string };
let B: { id: string };
let hr: Client, accB: Client, pay: Client, director: Client, accountant: Client, empC: Client, otherEmp: Client, payB: Client, sa: Client;
const RULE = `P7-${tag}`.toUpperCase();
const ids: Record<string, string> = {};
const key = () => randomUUID();

beforeAll(async () => {
  h = await boot();
  A = await makeCompany(h, 'p7A');
  B = await makeCompany(h, 'p7B');
  await h.prisma.companySettings.update({ where: { companyId: A.id }, data: { defaultRuleSetCode: RULE } });
  await h.prisma.companySettings.update({ where: { companyId: B.id }, data: { defaultRuleSetCode: RULE } });
  const u = {
    hr: await makeUser(h, 'p7hr', [{ companyId: A.id, role: 'HR' }]),
    pay: await makeUser(h, 'p7pay', [{ companyId: A.id, role: 'PAYROLL_MANAGER' }]),
    director: await makeUser(h, 'p7dir', [{ companyId: A.id, role: 'DIRECTOR' }]),
    accountant: await makeUser(h, 'p7acc', [{ companyId: A.id, role: 'ACCOUNTANT' }]),
    emp: await makeUser(h, 'p7emp', [{ companyId: A.id, role: 'EMPLOYEE' }]),
    other: await makeUser(h, 'p7oth', [{ companyId: A.id, role: 'EMPLOYEE' }]),
    payB: await makeUser(h, 'p7payb', [{ companyId: B.id, role: 'PAYROLL_MANAGER' }]),
    accB: await makeUser(h, 'p7accb', [{ companyId: B.id, role: 'ACCOUNTANT' }]),
    sa: await makeUser(h, 'p7sa', [], true),
  };
  [hr, pay, director, accountant, empC, otherEmp, payB, accB, sa] = await Promise.all(Object.values(u).map((x) => Client.login(h, x.email)));
  await sa.post('/platform/payroll-rules', { code: RULE, effectiveFrom: '2020-01-01', parameters: { rounding: { method: 'HALF_UP', scale: 0 }, prorata: { method: 'CALENDAR_DAYS' }, rules: [{ code: 'COT', label: 'Cotisation (fictive)', type: 'EMPLOYEE_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.05' }] } }).expect(201);
  const est = await hr.post('/establishments', { name: 'Siège', code: 'SG' });
  const dep = await hr.post('/departments', { name: 'Dir', code: 'DR' });
  const pos = await hr.post('/positions', { title: 'Agent' });
  const assignment = { establishmentId: est.body.id, departmentId: dep.body.id, positionId: pos.body.id };
  const mk = async (first: string, userId: string | null, salary: string) => {
    const e = (await hr.post('/employees', { firstName: first, lastName: 'Sept', hireDate: '2025-01-01', assignment, contract: { contractType: 'cdi', startDate: '2025-01-01' } }).expect(201)).body;
    await pay.post(`/employees/${e.id}/salaries`, { baseSalary: salary, effectiveFrom: '2025-01-01' }).expect(201);
    if (userId) await h.prisma.employee.update({ where: { id: e.id }, data: { userId } });
    return e.id as string;
  };
  ids.e1 = await mk('Eva', u.emp.id, '100000');
  ids.e2 = await mk('Ugo', u.other.id, '200000');
});
afterAll(async () => { await h.app.close(); });

describe('workflow d\'approbation', () => {
  it('soumission, rejet motivé, ré-approbation, droits', async () => {
    const p = (await pay.post('/payroll/periods', { year: 2026, month: 3 }).expect(201)).body.id;
    ids.period = p;
    await pay.post(`/payroll/periods/${p}/submit`, {}).expect(409); // pas encore calculée
    await pay.post(`/payroll/periods/${p}/calculate`, {}).expect(200);
    await hr.post(`/payroll/periods/${p}/submit`, {}).expect(403);
    await pay.post(`/payroll/periods/${p}/submit`, {}).expect(200);
    await pay.post(`/payroll/periods/${p}/approve`, {}).expect(403);
    await director.post(`/payroll/periods/${p}/reject`, { comment: 'x' }).expect(400);
    await director.post(`/payroll/periods/${p}/reject`, { comment: 'Erreur sur les primes' }).expect(200);
    await pay.post(`/payroll/periods/${p}/calculate`, {}).expect(200);
    await pay.post(`/payroll/periods/${p}/submit`, {}).expect(200);
    await payB.post(`/payroll/periods/${p}/approve`, {}).expect(403);
    await director.post(`/payroll/periods/${p}/approve`, {}).expect(200);
    await pay.post(`/payroll/periods/${p}/calculate`, {}).expect(409); // figée
    const res = (await pay.get(`/payroll/periods/${p}/results`).expect(200)).body;
    expect(res.items.every((r: { status: string }) => r.status === 'APPROVED')).toBe(true);
    ids.p1 = res.items.find((r: { employee: { firstName: string } }) => r.employee.firstName === 'Eva').id;
    ids.p2 = res.items.find((r: { employee: { firstName: string } }) => r.employee.firstName === 'Ugo').id;
  });

  it('les lignes de paie approuvées sont immuables en base (trigger)', async () => {
    await expect(h.prisma.$executeRawUnsafe(`UPDATE payroll_items SET amount = 1 WHERE "payrollId" = '${ids.p1}'`)).rejects.toThrow();
  });
});

describe('paiements', () => {
  const pay1 = (amount: string, k = key(), method = 'CASH', extra: object = {}) => accountant.post('/payments', { method, allocations: [{ payrollId: ids.p1, amount }], ...extra }, { 'Idempotency-Key': k });

  it('droits, clé d\'idempotence et référence obligatoires', async () => {
    await pay.post('/payments', { method: 'CASH', allocations: [{ payrollId: ids.p1, amount: '1' }] }, { 'Idempotency-Key': key() }).expect(403);
    await accountant.post('/payments', { method: 'CASH', allocations: [{ payrollId: ids.p1, amount: '1' }] }).expect(400);
    await pay1('1000', key(), 'BANK_TRANSFER').expect(400);
  });

  it('paiement partiel puis complet ; dépassement refusé ; période en cours de paiement', async () => {
    const net = (await accountant.get(`/payroll/periods/${ids.period}/dues`).expect(200)).body.items.find((i: { payrollId: string }) => i.payrollId === ids.p1);
    expect(net.net).toBe('95000');
    const first = await pay1('40000').expect(201);
    ids.pay = first.body.id;
    expect((await pay.get(`/payroll/periods/${ids.period}`).expect(200)).body.status).toBe('PAYMENT_IN_PROGRESS');
    await pay1('55001').expect(409);
    await pay1('55000', key(), 'BANK_TRANSFER', { reference: 'VIR-1' }).expect(201);
    const dues = (await accountant.get(`/payroll/periods/${ids.period}/dues`).expect(200)).body.items.find((i: { payrollId: string }) => i.payrollId === ids.p1);
    expect(dues).toMatchObject({ status: 'PAID', paid: '95000', remaining: '0' });
    await pay1('1').expect(409);
  });

  it('idempotence : même clé = même paiement ; clé réutilisée avec un autre montant = 409 ; concurrence sans doublon', async () => {
    const k = key();
    const a = await accountant.post('/payments', { method: 'CASH', allocations: [{ payrollId: ids.p2, amount: '10000' }] }, { 'Idempotency-Key': k }).expect(201);
    const b = await accountant.post('/payments', { method: 'CASH', allocations: [{ payrollId: ids.p2, amount: '10000' }] }, { 'Idempotency-Key': k }).expect(201);
    expect(b.body.id).toBe(a.body.id);
    expect(b.body.replayed).toBe(true);
    await accountant.post('/payments', { method: 'CASH', allocations: [{ payrollId: ids.p2, amount: '20000' }] }, { 'Idempotency-Key': k }).expect(409);
    // ========== Solde restant 180000 : de deux paiements concurrents de 100000, un seul passe ==========
    const rs2 = await Promise.all([1, 2].map(() => accountant.post('/payments', { method: 'CASH', allocations: [{ payrollId: ids.p2, amount: '100000' }] }, { 'Idempotency-Key': key() })));
    expect(rs2.map((r) => r.status).sort()).toEqual([201, 409]);
    const row = await h.prisma.payroll.findUniqueOrThrow({ where: { id: ids.p2 } });
    expect(row.paidAmount.lte(row.netAmount)).toBe(true);
  });

  it('annulation : motif obligatoire, trace conservée, solde rétabli', async () => {
    await accountant.post(`/payments/${ids.pay}/reverse`, { reason: 'x' }).expect(400);
    await accountant.post(`/payments/${ids.pay}/reverse`, { reason: 'Erreur de saisie' }).expect(200);
    await accountant.post(`/payments/${ids.pay}/reverse`, { reason: 'Encore une fois' }).expect(409);
    const row = await h.prisma.payroll.findUniqueOrThrow({ where: { id: ids.p1 } });
    expect(row.paidAmount.toString()).toBe('55000');
    expect(row.status).toBe('PARTIALLY_PAID');
    expect(await h.prisma.payment.count({ where: { reversedPaymentId: ids.pay } })).toBe(1);
  });

  it('isolation : autre entreprise ne voit pas les paiements', async () => {
    await accB.get(`/payroll/periods/${ids.period}/dues`).expect(404);
    await accB.post('/payments', { method: 'CASH', allocations: [{ payrollId: ids.p2, amount: '1' }] }, { 'Idempotency-Key': key() }).expect(404);
  });
});

describe('bulletins et espace employé', () => {
  it('génération depuis le snapshot, versionnée ; non publié = invisible pour l\'employé', async () => {
    await hr.post(`/payroll/payrolls/${ids.p1}/payslips`).expect(403);
    const g = (await pay.post(`/payroll/payrolls/${ids.p1}/payslips`).expect(201)).body;
    ids.slip = g.id;
    expect(g.number).toMatch(/-V1$/);
    expect(g.snapshot).toBeUndefined();
    expect((await empC.get('/me/payslips').expect(200)).body.items).toHaveLength(0);
    await empC.get(`/me/payslips/${ids.slip}/download-url`).expect(404);
    await empC.get('/payslips').expect(403);
  });

  it('publication : l\'employé voit le sien seulement ; téléchargement audité ; v2 remplace v1', async () => {
    await pay.post(`/payslips/${ids.slip}/publish`).expect(200);
    const mine = (await empC.get('/me/payslips').expect(200)).body.items;
    expect(mine).toHaveLength(1);
    expect((await otherEmp.get('/me/payslips').expect(200)).body.items).toHaveLength(0);
    await otherEmp.get(`/me/payslips/${ids.slip}/download-url`).expect(404);
    const url = (await empC.get(`/me/payslips/${ids.slip}/download-url`).expect(200)).body.url as string;
    const file = await request(h.app.getHttpServer()).get(url).expect(200);
    expect(file.headers['content-type']).toContain('pdf');
    expect(await h.prisma.auditLog.count({ where: { companyId: A.id, action: 'payslip.download' } })).toBeGreaterThan(0);
    const v2 = (await pay.post(`/payroll/payrolls/${ids.p1}/payslips`).expect(201)).body;
    expect(v2.number).toMatch(/-V2$/);
    expect((await h.prisma.payslip.findUniqueOrThrow({ where: { id: ids.slip } })).supersededAt).not.toBeNull();
    await pay.post(`/payslips/${ids.slip}/publish`).expect(409);
  });

  it('profil, accueil, paiements propres ; demande de correction whitelistée puis validée par la RH', async () => {
    expect((await empC.get('/me').expect(200)).body.firstName).toBe('Eva');
    expect((await empC.get('/me/home').expect(200)).body.unreadNotifications).toBeGreaterThanOrEqual(1);
    expect((await empC.get('/me/payments').expect(200)).body.items.length).toBeGreaterThan(0);
    await empC.post('/me/correction-requests', { field: 'salary', proposedValue: '9999999' }).expect(400);
    const r = (await empC.post('/me/correction-requests', { field: 'phone', proposedValue: '+22670000000' }).expect(201)).body;
    await empC.post(`/correction-requests/${r.id}/approve`, {}).expect(403);
    await hr.post(`/correction-requests/${r.id}/approve`, {}).expect(200);
    await hr.post(`/correction-requests/${r.id}/approve`, {}).expect(409);
    expect((await h.prisma.employee.findUniqueOrThrow({ where: { id: ids.e1 } })).phone).toBe('+22670000000');
  });
});

describe('rapports', () => {
  it('tableau de bord et export CSV protégé contre l\'injection de formule', async () => {
    const d = (await director.get('/reports/dashboard').expect(200)).body;
    expect(d.lastPeriod).not.toBeNull();
    await empC.get('/reports/dashboard').expect(403);
    const csv = await director.get('/reports/employees.csv').expect(200);
    expect(csv.text).toContain('Matricule');
    expect(csv.text).not.toMatch(/;=CMD/);
  });
});
