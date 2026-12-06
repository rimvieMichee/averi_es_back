import { boot, Client, Harness, makeCompany, makeUser, tag } from './support/harness.js';

// ========== Tests e2e : rémunération, règles versionnées, calcul de paie (règles FICTIVES) ==========
let h: Harness;
let A: { id: string };
let B: { id: string };
let hr: Client, pay: Client, director: Client, accountant: Client, admin: Client, hrB: Client, payB: Client, sa: Client;
const ids: Record<string, string> = {};
const RULE_CODE = `E2E-${tag}`.toUpperCase();
const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

const params = {
  rounding: { method: 'HALF_UP', scale: 0 }, prorata: { method: 'CALENDAR_DAYS' },
  rules: [
    { code: 'COT', label: 'Cotisation (fictive)', type: 'EMPLOYEE_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.05' },
    { code: 'PAT', label: 'Patronale (fictive)', type: 'EMPLOYER_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.1' },
  ],
};

beforeAll(async () => {
  h = await boot();
  A = await makeCompany(h, 'payA');
  B = await makeCompany(h, 'payB');
  await h.prisma.companySettings.update({ where: { companyId: A.id }, data: { defaultRuleSetCode: RULE_CODE } });
  await h.prisma.companySettings.update({ where: { companyId: B.id }, data: { defaultRuleSetCode: RULE_CODE } });
  const users = {
    hr: await makeUser(h, 'phr', [{ companyId: A.id, role: 'HR' }]),
    pay: await makeUser(h, 'ppay', [{ companyId: A.id, role: 'PAYROLL_MANAGER' }]),
    director: await makeUser(h, 'pdir', [{ companyId: A.id, role: 'DIRECTOR' }]),
    accountant: await makeUser(h, 'pacc', [{ companyId: A.id, role: 'ACCOUNTANT' }]),
    admin: await makeUser(h, 'padm', [{ companyId: A.id, role: 'ADMIN' }]),
    hrB: await makeUser(h, 'phrb', [{ companyId: B.id, role: 'HR' }]),
    payB: await makeUser(h, 'ppayb', [{ companyId: B.id, role: 'PAYROLL_MANAGER' }]),
    sa: await makeUser(h, 'psa', [], true),
  };
  [hr, pay, director, accountant, admin, hrB, payB, sa] = await Promise.all(Object.values(users).map((u) => Client.login(h, u.email)));
  const est = await hr.post('/establishments', { name: 'Siège', code: 'SG' });
  const dep = await hr.post('/departments', { name: 'Dir', code: 'DR' });
  const pos = await hr.post('/positions', { title: 'Agent' });
  ids.assignment = JSON.stringify({ establishmentId: est.body.id, departmentId: dep.body.id, positionId: pos.body.id });
});
afterAll(async () => { await h.app.close(); });

const hire = (client: Client, first: string, hireDate: string, contract = true) =>
  client.post('/employees', { firstName: first, lastName: 'Paie', hireDate, assignment: JSON.parse(ids.assignment), ...(contract ? { contract: { contractType: 'cdi', startDate: hireDate } } : {}) });

describe('règles de paie versionnées', () => {
  it('création réservée à la plateforme, paramètres validés, démonstration par défaut', async () => {
    await pay.post('/platform/payroll-rules', {}).expect(403);
    const bad = await sa.post('/platform/payroll-rules', { code: RULE_CODE, effectiveFrom: '2020-01-01', parameters: { rounding: { method: 'X' } } }).expect(409);
    expect(bad.body.code).toBe('INVALID_RULES');
    const ok = await sa.post('/platform/payroll-rules', { code: RULE_CODE, effectiveFrom: '2020-01-01', parameters: params }).expect(201);
    expect(ok.body).toMatchObject({ version: 1, isDemo: true });
    ids.rule = ok.body.id;
    const v2 = await sa.post('/platform/payroll-rules', { code: RULE_CODE, effectiveFrom: '2030-01-01', parameters: params }).expect(201);
    expect(v2.body.version).toBe(2);
  });
  it('la liste des règles est visible par la paie', async () => {
    const rules = await pay.get('/payroll/rules').expect(200);
    expect(rules.body.some((r: { code: string }) => r.code === RULE_CODE)).toBe(true);
    await hr.get('/payroll/rules').expect(403);
  });
});

describe('rémunération', () => {
  it('droits : la RH et l\'admin n\'ont pas accès aux salaires ; direction et comptable en lecture seule', async () => {
    const e = (await hire(hr, 'Alice', day(2025, 1, 1)).expect(201)).body;
    ids.alice = e.id;
    await hr.get(`/employees/${e.id}/salaries`).expect(403);
    await hr.post(`/employees/${e.id}/salaries`, { baseSalary: '1', effectiveFrom: day(2025, 1, 1) }).expect(403);
    await admin.get(`/employees/${e.id}/salaries`).expect(403);
    await pay.post(`/employees/${e.id}/salaries`, { baseSalary: '200000', effectiveFrom: day(2025, 1, 1) }).expect(201);
    await director.get(`/employees/${e.id}/salaries`).expect(200);
    await accountant.get(`/employees/${e.id}/salaries`).expect(200);
    await director.post(`/employees/${e.id}/salaries`, { baseSalary: '1', effectiveFrom: day(2026, 1, 1) }).expect(403);
  });

  it('une augmentation crée une nouvelle période d\'effet sans écraser l\'historique', async () => {
    await pay.post(`/employees/${ids.alice}/salaries`, { baseSalary: '250000', effectiveFrom: day(2025, 7, 1) }).expect(201);
    await pay.post(`/employees/${ids.alice}/salaries`, { baseSalary: '1', effectiveFrom: day(2025, 3, 1) }).expect(409);
    const hist = (await pay.get(`/employees/${ids.alice}/salaries`).expect(200)).body;
    expect(hist).toHaveLength(2);
    expect(hist[1].baseSalary).toBe('200000');
    expect(hist[1].effectiveTo).toBe('2025-06-30T00:00:00.000Z');
    expect(hist[0].effectiveTo).toBeNull();
    // ========== L'historique RH ne révèle pas le montant ==========
    const rhHist = JSON.stringify((await hr.get(`/employees/${ids.alice}/history`).expect(200)).body);
    expect(rhHist).toContain('SALARY_CHANGED');
    expect(rhHist).not.toContain('250000');
  });

  it('éléments de salaire : création, doublon, attribution datée, variable refusée à l\'attribution fixe', async () => {
    const fixed = await pay.post('/salary-components', { code: 'LOGEMENT', label: 'Indemnité logement', type: 'EARNING', nature: 'FIXED' }).expect(201);
    const variable = await pay.post('/salary-components', { code: 'PRIME', label: 'Prime', type: 'EARNING', nature: 'VARIABLE' }).expect(201);
    await pay.post('/salary-components', { code: 'logement', label: 'xx', type: 'EARNING', nature: 'FIXED' }).expect(409);
    await pay.post('/salary-components', { code: 'BAD', label: 'xx', type: 'WHATEVER', nature: 'FIXED' }).expect(400);
    ids.fixed = fixed.body.id; ids.variable = variable.body.id;
    await pay.post(`/employees/${ids.alice}/components`, { componentId: ids.fixed, amount: '30000', effectiveFrom: day(2025, 1, 1) }).expect(201);
    await pay.post(`/employees/${ids.alice}/components`, { componentId: ids.variable, amount: '1', effectiveFrom: day(2025, 1, 1) }).expect(409);
    await pay.post(`/employees/${ids.alice}/components`, { componentId: ids.fixed, amount: '40000', effectiveFrom: day(2025, 1, 1) }).expect(409);
    await pay.post(`/employees/${ids.alice}/components`, { componentId: ids.fixed, amount: '40000', effectiveFrom: day(2026, 5, 1) }).expect(201);
  });

  it('isolation : l\'autre entreprise ne voit ni salaires ni éléments', async () => {
    await payB.get(`/employees/${ids.alice}/salaries`).expect(404);
    await payB.post(`/employees/${ids.alice}/salaries`, { baseSalary: '1', effectiveFrom: day(2026, 1, 1) }).expect(404);
    const comps = await payB.get('/salary-components').expect(200);
    expect(comps.body).toHaveLength(0);
    await payB.post(`/employees/${ids.alice}/components`, { componentId: ids.fixed, amount: '1', effectiveFrom: day(2026, 1, 1) }).expect(404);
  });
});

describe('calcul de la paie', () => {
  let period: string;
  const emp: Record<string, string> = {};

  beforeAll(async () => {
    // ========== Population : Alice (mois complet), Bob (embauché le 16 juin), Carl (sans salaire), Dina (sans contrat) ==========
    emp.alice = ids.alice;
    emp.bob = (await hire(hr, 'Bob', day(2026, 6, 16)).expect(201)).body.id;
    emp.carl = (await hire(hr, 'Carl', day(2025, 1, 1)).expect(201)).body.id;
    emp.dina = (await hire(hr, 'Dina', day(2025, 1, 1), false).expect(201)).body.id;
    emp.late = (await hire(hr, 'Late', day(2026, 7, 10)).expect(201)).body.id;
    await pay.post(`/employees/${emp.bob}/salaries`, { baseSalary: '300000', effectiveFrom: day(2026, 6, 16) }).expect(201);
    await pay.post(`/employees/${emp.dina}/salaries`, { baseSalary: '100000', effectiveFrom: day(2025, 1, 1) }).expect(201);
  });

  it('droits : création/calcul réservés au gestionnaire ; lecture par direction et comptable', async () => {
    await hr.post('/payroll/periods', { year: 2026, month: 6 }).expect(403);
    await director.post('/payroll/periods', { year: 2026, month: 6 }).expect(403);
    const res = await pay.post('/payroll/periods', { year: 2026, month: 6 }).expect(201);
    period = res.body.id;
    expect(res.body.status).toBe('DRAFT');
    await pay.post('/payroll/periods', { year: 2026, month: 6 }).expect(409);
    await pay.post('/payroll/periods', { year: 2026, month: 13 }).expect(400);
    await director.get(`/payroll/periods/${period}`).expect(200);
    await accountant.get('/payroll/periods').expect(200);
    await admin.get('/payroll/periods').expect(403);
  });

  it('la période épingle le jeu de règles applicable à sa date', async () => {
    const p = (await pay.get(`/payroll/periods/${period}`).expect(200)).body;
    expect(p.ruleVersion).toMatchObject({ code: RULE_CODE, version: 1, isDemo: true });
  });

  it('variables : élément fixe refusé, variable acceptée, doublon refusé', async () => {
    await pay.put(`/payroll/periods/${period}/variables`, { items: [{ employeeId: emp.alice, componentId: ids.fixed, amount: '1' }] }).expect(409);
    await pay.put(`/payroll/periods/${period}/variables`, { items: [{ employeeId: emp.alice, componentId: ids.variable, amount: '10', }, { employeeId: emp.alice, componentId: ids.variable, amount: '20' }] }).expect(409);
    await pay.put(`/payroll/periods/${period}/variables`, { items: [{ employeeId: emp.alice, componentId: ids.variable, amount: '50000', note: 'Prime juin' }] }).expect(200);
  });

  it('calcule : totaux, prorata, anomalies bloquantes, avertissement de démonstration', async () => {
    const res = await pay.post(`/payroll/periods/${period}/calculate`, {}).expect(200);
    expect(res.body.status).toBe('NEEDS_REVIEW');
    const results = (await pay.get(`/payroll/periods/${period}/results`).expect(200)).body;
    // ========== late (embauché en juillet) est exclu : 4 paies ==========
    expect(results.totals.headcount).toBe(4);
    const byName = Object.fromEntries(results.items.map((r: { employee: { firstName: string } }) => [r.employee.firstName, r]));
    // ========== Alice : 250000 + 40000 (logement) + 50000 (prime) = 340000 brut ; cotisation 5 % = 17000 ==========
    expect(byName.Alice.gross).toBe('340000');
    expect(byName.Alice.net).toBe('323000');
    // ========== Bob : 15 jours sur 30 à 300000 = 150000 ==========
    expect(byName.Bob.gross).toBe('150000');
    expect(byName.Carl.blocking).toBe(1);
    expect(byName.Dina.blocking).toBe(1);
    expect(results.totals.blockingAnomalies).toBe(2);
    expect(results.totals.warnings).toBeGreaterThanOrEqual(4);
    expect(Object.keys(byName)).not.toContain('Late');
    const onlyIssues = (await pay.get(`/payroll/periods/${period}/results?anomalies=true`).expect(200)).body;
    expect(onlyIssues.items.map((r: { employee: { firstName: string } }) => r.employee.firstName).sort()).toEqual(['Carl', 'Dina']);
    ids.aliceP = byName.Alice.id;
  });

  it('détail : chaque ligne est explicable, entrées figées, version de règles, aperçu non définitif', async () => {
    const d = (await director.get(`/payroll/periods/${period}/results/${ids.aliceP}`).expect(200)).body;
    expect(d.preview).toBe(true);
    expect(d.ruleVersion.isDemo).toBe(true);
    expect(d.inputSnapshot.engine).toBe('averi-engine/1');
    expect(d.inputSnapshot.input.salaries.length).toBe(2);
    const cot = d.items.find((i: { componentCode: string }) => i.componentCode === 'COT');
    expect(cot.explanation.rule).toBe('COT');
    expect(cot.rateSnapshot).toBe('0.05');
    expect(d.items[0].componentCode).toBe('BASE');
  });

  it('isolation : l\'autre entreprise ne voit ni la période, ni les résultats, ni ne calcule', async () => {
    await payB.get(`/payroll/periods/${period}`).expect(404);
    await payB.get(`/payroll/periods/${period}/results`).expect(404);
    await payB.get(`/payroll/periods/${period}/results/${ids.aliceP}`).expect(404);
    await payB.post(`/payroll/periods/${period}/calculate`, {}).expect(404);
    await payB.put(`/payroll/periods/${period}/variables`, { items: [] }).expect(404);
    expect((await payB.get('/payroll/periods').expect(200)).body.items).toHaveLength(0);
  });

  it('recalcul : la correction des données source modifie le résultat et incrémente la version', async () => {
    // ========== Correction de la donnée source (salaire manquant) puis recalcul ==========
    await pay.post(`/employees/${emp.carl}/salaries`, { baseSalary: '120000', effectiveFrom: day(2025, 1, 1) }).expect(201);
    await pay.post(`/payroll/periods/${period}/calculate`, {}).expect(200);
    const results = (await pay.get(`/payroll/periods/${period}/results`).expect(200)).body;
    expect(results.totals.blockingAnomalies).toBe(1);
    const carl = results.items.find((r: { employee: { firstName: string } }) => r.employee.firstName === 'Carl');
    expect(carl.gross).toBe('120000');
    expect(carl.calculationVersion).toBe(2);
  });

  it('un nouveau salaire futur ne change pas le résultat calculé tant qu\'on ne recalcule pas', async () => {
    const before = (await pay.get(`/payroll/periods/${period}/results/${ids.aliceP}`).expect(200)).body.grossAmount;
    await pay.post(`/employees/${emp.alice}/salaries`, { baseSalary: '999999', effectiveFrom: day(2026, 6, 20) }).expect(201);
    expect((await pay.get(`/payroll/periods/${period}/results/${ids.aliceP}`).expect(200)).body.grossAmount).toBe(before);
  });

  it('calcul restreint à une sélection d\'employés', async () => {
    await pay.post(`/payroll/periods/${period}/calculate`, { employeeIds: [emp.bob] }).expect(200);
    const results = (await pay.get(`/payroll/periods/${period}/results`).expect(200)).body;
    expect(results.totals.headcount).toBe(4);
    await pay.post(`/payroll/periods/${period}/calculate`, { employeeIds: [emp.late] }).expect(404);
  });

  it('calculs simultanés : jamais de paie en double ni de période bloquée', async () => {
    const rs = await Promise.all([1, 2, 3].map(() => pay.post(`/payroll/periods/${period}/calculate`, {})));
    expect(rs.some((r) => r.status === 200)).toBe(true);
    expect(rs.every((r) => [200, 409].includes(r.status))).toBe(true);
    expect(await h.prisma.payroll.count({ where: { periodId: period } })).toBe(4);
    expect((await pay.get(`/payroll/periods/${period}`).expect(200)).body.status).toBe('NEEDS_REVIEW');
  });
});

describe('validation d\'un jeu de règles', () => {
  it('seule la validation nommée lève le statut démonstration ; la période suivante épingle ce jeu', async () => {
    await pay.post(`/platform/payroll-rules/${ids.rule}/validate`, { validatedBy: 'x', confirm: 'CONFIRM' }).expect(403);
    await sa.post(`/platform/payroll-rules/${ids.rule}/validate`, { validatedBy: 'Expert paie fictif', confirm: 'NON' }).expect(400);
    const ok = await sa.post(`/platform/payroll-rules/${ids.rule}/validate`, { validatedBy: 'Expert paie fictif', confirm: 'CONFIRM' }).expect(200);
    expect(ok.body).toMatchObject({ isDemo: false, validatedBy: 'Expert paie fictif' });
    const p = await pay.post('/payroll/periods', { year: 2026, month: 5 }).expect(201);
    const detail = (await pay.get(`/payroll/periods/${p.body.id}`).expect(200)).body;
    expect(detail.ruleVersion.isDemo).toBe(false);
    // ========== La période déjà créée garde SA version (aucun effet rétroactif) ==========
    const old = (await pay.get('/payroll/periods?month=6').expect(200)).body.items[0];
    const oldDetail = (await pay.get(`/payroll/periods/${old.id}`).expect(200)).body;
    expect(oldDetail.ruleVersion.version).toBe(1);
  });
});
