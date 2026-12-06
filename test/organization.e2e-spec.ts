import request from 'supertest';
import { boot, Client, Harness, makeCompany, makeUser, PDF, PNG, tag } from './support/harness.js';

// ========== Tests e2e : organisation, employés, contrats, documents, utilisateurs ==========
let h: Harness;
let A: { id: string };
let B: { id: string };
let hr: Client, admin: Client, pay: Client, hrB: Client, director: Client, manager: Client, accountant: Client;
const ids: Record<string, string> = {};

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  h = await boot();
  A = await makeCompany(h, 'orgA');
  B = await makeCompany(h, 'orgB');
  const u = {
    hr: await makeUser(h, 'hr', [{ companyId: A.id, role: 'HR' }]),
    admin: await makeUser(h, 'adm', [{ companyId: A.id, role: 'ADMIN' }]),
    pay: await makeUser(h, 'pay', [{ companyId: A.id, role: 'PAYROLL_MANAGER' }]),
    hrB: await makeUser(h, 'hrb', [{ companyId: B.id, role: 'HR' }]),
    director: await makeUser(h, 'dir', [{ companyId: A.id, role: 'DIRECTOR' }]),
    manager: await makeUser(h, 'mgr', [{ companyId: A.id, role: 'MANAGER' }]),
    accountant: await makeUser(h, 'acc', [{ companyId: A.id, role: 'ACCOUNTANT' }]),
  };
  [hr, admin, pay, hrB, director, manager, accountant] = await Promise.all(Object.values(u).map((x) => Client.login(h, x.email)));
  ids.managerUser = u.manager.id;
});
afterAll(async () => { await h.app.close(); });

describe('organisation', () => {
  it('crée établissement, département hiérarchique et poste ; refuse les doublons', async () => {
    const est = await hr.post('/establishments', { name: 'Siège', code: 'SIEGE' }).expect(201);
    await hr.post('/establishments', { name: 'Autre', code: 'SIEGE' }).expect(409);
    const dep = await hr.post('/departments', { name: 'Direction', code: 'DIR' }).expect(201);
    const sub = await hr.post('/departments', { name: 'Compta', code: 'CPT', parentId: dep.body.id }).expect(201);
    const pos = await hr.post('/positions', { title: 'Agent', category: 'Employé', level: 'N1' }).expect(201);
    ids.est = est.body.id; ids.dep = dep.body.id; ids.sub = sub.body.id; ids.pos = pos.body.id;
    // ========== Cycle interdit : le parent ne peut pas devenir enfant de son enfant ==========
    await hr.patch(`/departments/${dep.body.id}`, { parentId: sub.body.id }).expect(409);
  });

  it('lecture pour la paie, écriture refusée', async () => {
    await pay.get('/departments').expect(200);
    await pay.post('/departments', { name: 'X', code: 'XX' }).expect(403);
  });

  it('isolation : un département parent d\'une autre entreprise est introuvable', async () => {
    const depB = await hrB.post('/departments', { name: 'Autre', code: 'AUT' }).expect(201);
    await hr.post('/departments', { name: 'Intrus', code: 'INT', parentId: depB.body.id }).expect(404);
    await hr.patch(`/departments/${depB.body.id}`, { name: 'piraté' }).expect(404);
    const list = await hr.get('/departments').expect(200);
    expect(list.body.items.map((d: { id: string }) => d.id)).not.toContain(depB.body.id);
  });
});

describe('employés', () => {
  const payload = () => ({
    firstName: 'Awa', lastName: 'Ouedraogo', hireDate: day(-100), email: 'awa@test.local', phone: '70000000', birthDate: '1990-05-01', cnssNumber: 'C-123',
    assignment: { establishmentId: ids.est, departmentId: ids.dep, positionId: ids.pos },
    contract: { contractType: 'cdd', startDate: day(-100), endDate: day(20) },
  });

  it('crée un employé avec affectation, contrat et matricule généré', async () => {
    const res = await hr.post('/employees', payload()).expect(201);
    expect(res.body.employeeNumber).toMatch(/^M-\d{4}$/);
    expect(res.body.assignment.department.name).toBe('Direction');
    expect(res.body.contract.contractType).toBe('CDD');
    ids.emp = res.body.id;
    const hist = await hr.get(`/employees/${ids.emp}/history`).expect(200);
    expect(hist.body[0].eventType).toBe('HIRED');
  });

  it('matricule imposé unique par entreprise', async () => {
    await hr.post('/employees', { ...payload(), employeeNumber: 'MAT-1', email: 'b@test.local' }).expect(201);
    await hr.post('/employees', { ...payload(), employeeNumber: 'MAT-1' }).expect(409);
  });

  it('rémunération initiale protégée : refusée à la RH sans compensation.manage', async () => {
    const res = await hr.post('/employees', { ...payload(), initialSalary: { baseSalary: '200000' } }).expect(403);
    expect(res.body.code).toBe('SALARY_FIELD_PROTECTED');
    await pay.post('/employees', payload()).expect(403);
  });

  it('refuse des références d\'une autre entreprise', async () => {
    const estB = await hrB.post('/establishments', { name: 'SB', code: 'SB2' }).expect(201);
    await hr.post('/employees', { ...payload(), assignment: { ...payload().assignment, establishmentId: estB.body.id } }).expect(404);
  });

  it('données personnelles masquées pour la paie (lecture limitée) mais visibles pour la RH', async () => {
    const full = await hr.get(`/employees/${ids.emp}`).expect(200);
    expect(full.body.email).toBe('awa@test.local');
    expect(full.body.cnssNumber).toBe('C-123');
    const limited = await pay.get(`/employees/${ids.emp}`).expect(200);
    for (const k of ['email', 'phone', 'birthDate', 'cnssNumber', 'address', 'emergencyContact']) expect(limited.body).not.toHaveProperty(k);
    await pay.get(`/employees/${ids.emp}/history`).expect(403);
  });

  it('liste filtrée, paginée côté serveur', async () => {
    const res = await hr.get(`/employees?departmentId=${ids.dep}&pageSize=1&sort=hireDate&dir=desc`).expect(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 1 });
    expect(res.body.total).toBeGreaterThanOrEqual(2);
    expect(res.body.items).toHaveLength(1);
    await hr.get('/employees?pageSize=1000').expect(400);
    await hr.get('/employees?sort=password').expect(400);
  });

  it('isolation : l\'autre entreprise ne voit ni ne modifie cet employé', async () => {
    await hrB.get(`/employees/${ids.emp}`).expect(404);
    await hrB.patch(`/employees/${ids.emp}`, { firstName: 'X' }).expect(404);
    await hrB.post(`/employees/${ids.emp}/status`, { status: 'SUSPENDED' }).expect(404);
    await hrB.get(`/employees/${ids.emp}/history`).expect(404);
    expect((await hrB.get('/employees').expect(200)).body.items.map((e: { id: string }) => e.id)).not.toContain(ids.emp);
  });

  it('manager : ne voit que son équipe directe', async () => {
    const mgrEmp = (await hr.post('/employees', { ...payload(), firstName: 'Chef', email: 'chef@test.local', contract: undefined }).expect(201)).body;
    await h.prisma.employee.update({ where: { id: mgrEmp.id }, data: { userId: ids.managerUser } });
    const member = (await hr.post('/employees', { ...payload(), firstName: 'Equipier', email: 'eq@test.local', contract: undefined, assignment: { ...payload().assignment, managerEmployeeId: mgrEmp.id } }).expect(201)).body;
    const list = await manager.get('/employees').expect(200);
    expect(list.body.items.map((e: { id: string }) => e.id)).toEqual([member.id]);
    await manager.get(`/employees/${ids.emp}`).expect(404);
  });

  it('nouvelle affectation : historique conservé, date postérieure obligatoire', async () => {
    const pos2 = await hr.post('/positions', { title: 'Chef de service' }).expect(201);
    const body = { establishmentId: ids.est, departmentId: ids.sub, positionId: pos2.body.id };
    await hr.post(`/employees/${ids.emp}/assignments`, { ...body, effectiveFrom: day(-200) }).expect(409);
    const res = await hr.post(`/employees/${ids.emp}/assignments`, { ...body, effectiveFrom: day(-10) }).expect(201);
    expect(res.body).toHaveLength(2);
    expect(res.body[1].effectiveTo).not.toBeNull();
    expect((await hr.get(`/employees/${ids.emp}`).expect(200)).body.assignment.department.name).toBe('Compta');
    // ========== Désactiver un poste utilisé est refusé ==========
    await hr.patch(`/positions/${pos2.body.id}`, { isActive: false }).expect(409);
  });

  it('transitions de statut contrôlées, sortie clôture les contrats', async () => {
    await hr.post(`/employees/${ids.emp}/status`, { status: 'NOTICE' }).expect(200);
    await hr.post(`/employees/${ids.emp}/status`, { status: 'SUSPENDED' }).expect(409);
    await hr.post(`/employees/${ids.emp}/status`, { status: 'EXITED' }).expect(400);
    await hr.post(`/employees/${ids.emp}/status`, { status: 'EXITED', exitDate: day(-1) }).expect(200);
    const c = await hr.get(`/employees/${ids.emp}/contracts`).expect(200);
    expect(c.body[0].status).toBe('TERMINATED');
    await hr.post(`/employees/${ids.emp}/status`, { status: 'ACTIVE' }).expect(409);
  });

  it('un employé sorti reste consultable avec son historique', async () => {
    const hist = await hr.get(`/employees/${ids.emp}/history`).expect(200);
    expect(hist.body.map((x: { eventType: string }) => x.eventType)).toEqual(expect.arrayContaining(['HIRED', 'STATUS_CHANGED', 'ASSIGNED']));
  });
});

describe('contrats', () => {
  let emp: string;
  let contract: string;

  beforeAll(async () => {
    const e = await hr.post('/employees', {
      firstName: 'Ibrahim', lastName: 'Contrat', hireDate: day(-200), assignment: { establishmentId: ids.est, departmentId: ids.dep, positionId: ids.pos },
    }).expect(201);
    emp = e.body.id;
  });

  it('crée un CDD ; deux contrats actifs simultanés refusés', async () => {
    const c = await hr.post(`/employees/${emp}/contracts`, { contractType: 'cdd', startDate: day(-200), endDate: day(15) }).expect(201);
    contract = c.body.id;
    await hr.post(`/employees/${emp}/contracts`, { contractType: 'cdi', startDate: day(-5) }).expect(409);
    await hr.post(`/employees/${emp}/contracts`, { contractType: 'cdi', startDate: day(10), endDate: day(5) }).expect(409);
  });

  it('alertes : contrats expirant bientôt', async () => {
    const res = await hr.get('/contracts?expiringInDays=30').expect(200);
    expect(res.body.items.map((c: { id: string }) => c.id)).toContain(contract);
    const none = await hr.get('/contracts?expiringInDays=5').expect(200);
    expect(none.body.items.map((c: { id: string }) => c.id)).not.toContain(contract);
  });

  it('renouvellement : ancien contrat clôturé, nouveau chaîné', async () => {
    const res = await hr.post(`/contracts/${contract}/renew`, { startDate: day(16), endDate: day(380), contractType: 'cdd' }).expect(201);
    expect(res.body.previousContractId).toBe(contract);
    const old = await hr.get(`/contracts/${contract}`).expect(200);
    expect(old.body.status).toBe('EXPIRED');
    await hr.patch(`/contracts/${contract}`, { jobTitle: 'x' }).expect(409);
  });

  it('un contrat échu n\'est jamais effectivement actif, et le job le marque expiré', async () => {
    const e = await hr.post('/employees', { firstName: 'Old', lastName: 'Timer', hireDate: day(-400), assignment: { establishmentId: ids.est, departmentId: ids.dep, positionId: ids.pos } }).expect(201);
    const c = await hr.post(`/employees/${e.body.id}/contracts`, { contractType: 'cdd', startDate: day(-400), endDate: day(-3) }).expect(201);
    expect(c.body.effectiveStatus).toBe('EXPIRED');
    const { ContractsService } = await import('../src/contracts/contracts.service.js');
    expect(await h.app.get(ContractsService).expireDue()).toBeGreaterThanOrEqual(1);
    expect((await hr.get(`/contracts/${c.body.id}`).expect(200)).body.status).toBe('EXPIRED');
  });

  it('rémunération contractuelle invisible sans compensation.read, protégée en écriture', async () => {
    const res = await hr.post(`/employees/${emp}/contracts`, { contractType: 'cdi', startDate: day(400), contractualSalary: '300000', status: 'DRAFT' }).expect(403);
    expect(res.body.code).toBe('SALARY_FIELD_PROTECTED');
    const list = await pay.get('/contracts').expect(200);
    expect(list.body.items.length).toBeGreaterThan(0);
    await accountant.get('/contracts').expect(403);
  });

  it('notifications idempotentes sur rejeu du job', async () => {
    const { NotificationsService } = await import('../src/notifications/notifications.service.js');
    const svc = h.app.get(NotificationsService);
    const first = await svc.generateContractAlerts();
    const second = await svc.generateContractAlerts();
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBe(0);
    const mine = await hr.get('/notifications').expect(200);
    expect(mine.body.unread).toBeGreaterThanOrEqual(0);
    if (mine.body.items[0]) await hr.post(`/notifications/${mine.body.items[0].id}/read`).expect(200);
  });
});

describe('documents', () => {
  let doc: string;

  it('dépôt valide (PDF), contenu réel contrôlé', async () => {
    const res = await hr.upload(`/employees/${ids.emp}/documents`, PDF, 'diplome.pdf', { category: 'DIPLOMA', title: 'Licence' }).expect(201);
    doc = res.body.id;
    expect(res.body).not.toHaveProperty('storageKey');
  });

  it('refuse un faux PDF, une extension trompeuse, un type interdit et un fichier trop gros', async () => {
    await hr.upload(`/employees/${ids.emp}/documents`, Buffer.from('MZ-executable'), 'virus.pdf').expect(400);
    await hr.upload(`/employees/${ids.emp}/documents`, PNG, 'image.pdf').expect(400);
    await hr.upload(`/employees/${ids.emp}/documents`, Buffer.from('<script>alert(1)</script>'), 'x.html').expect(400);
    await hr.upload(`/employees/${ids.emp}/documents`, Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024)]), 'big.pdf').expect(413);
  });

  it('URL signée courte : accès par jeton, expiration et falsification refusées', async () => {
    const res = await hr.get(`/documents/${doc}/download-url`).expect(200);
    expect(res.body.expiresInSeconds).toBe(60);
    const file = await request(h.app.getHttpServer()).get(res.body.url).expect(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    expect(file.headers['content-disposition']).toContain('attachment');
    await request(h.app.getHttpServer()).get(res.body.url.slice(0, -3) + 'abc').expect(404);
    await request(h.app.getHttpServer()).get('/api/v1/files/download').expect(404);
    await request(h.app.getHttpServer()).get('/api/v1/files/download?t=../../etc/passwd').expect(404);
  });

  it('isolation : l\'autre entreprise ne peut ni lister ni télécharger', async () => {
    await hrB.get(`/documents/${doc}/download-url`).expect(404);
    await hrB.get(`/employees/${ids.emp}/documents`).expect(200).then((r) => expect(r.body.items).toHaveLength(0));
    await hrB.upload(`/employees/${ids.emp}/documents`, PDF, 'a.pdf').expect(404);
    await hrB.post(`/documents/${doc}/archive`).expect(404);
  });

  it('droits : la paie ne lit pas les documents, la RH publie et archive', async () => {
    await pay.get('/documents').expect(403);
    await hr.patch(`/documents/${doc}`, { isPublished: true }).expect(200);
    await hr.upload(`/employees/${ids.emp}/documents`, PNG, 'id.png', { category: 'IDENTITY' }).expect(201);
    const logs = await h.prisma.auditLog.count({ where: { companyId: A.id, action: 'document.upload' } });
    expect(logs).toBeGreaterThanOrEqual(2);
    await hr.post(`/documents/${doc}/archive`).expect(200);
    expect((await hr.get(`/employees/${ids.emp}/documents`).expect(200)).body.items.map((d: { id: string }) => d.id)).not.toContain(doc);
  });

  it('téléchargement d\'un document sensible audité', async () => {
    const list = await hr.get(`/employees/${ids.emp}/documents?category=IDENTITY`).expect(200);
    await hr.get(`/documents/${list.body.items[0].id}/download-url`).expect(200);
    expect(await h.prisma.auditLog.count({ where: { companyId: A.id, action: 'document.download' } })).toBe(1);
  });
});

describe('utilisateurs, rôles, paramètres et audit', () => {
  it('seul l\'administrateur gère les utilisateurs', async () => {
    await hr.get('/users').expect(403);
    await director.get('/roles').expect(403);
    const list = await admin.get('/users').expect(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(list.body)).not.toMatch(/passwordHash/);
  });

  it('invitation d\'un utilisateur avec ses rôles, puis activation', async () => {
    const email = `newhr-${tag}@test.local`;
    await admin.post('/users/invite', { email, firstName: 'Nina', lastName: 'Nouvelle', roleCodes: ['HR'] }).expect(201);
    await admin.post('/users/invite', { email, firstName: 'Nina', lastName: 'Nouvelle', roleCodes: ['NOPE'] }).expect(404);
    const { mails } = await import('./support/harness.js');
    const token = mails.at(-1)!.body.match(/token=([\w-]+)/)![1];
    await request(h.app.getHttpServer()).post('/api/v1/auth/accept-invitation').send({ token, password: 'Nouvelle#Pass-2026' }).expect(200);
    const c = await Client.login(h, email, 'Nouvelle#Pass-2026');
    expect((await c.get('/auth/me').expect(200)).body.roles).toEqual(['HR']);
  });

  it('séparation des tâches dans les rôles et protection de l\'administrateur', async () => {
    const roles = (await admin.get('/roles').expect(200)).body as { id: string; code: string; permissions: string[] }[];
    const dir = roles.find((r) => r.code === 'DIRECTOR')!;
    const bad = await admin.put(`/roles/${dir.id}/permissions`, { permissions: [...dir.permissions, 'payroll.calculate'] }).expect(409);
    expect(bad.body.code).toBe('SEGREGATION_OF_DUTIES');
    await admin.put(`/roles/${dir.id}/permissions`, { permissions: ['nope.x'] }).expect(400);
    const adm = roles.find((r) => r.code === 'ADMIN')!;
    await admin.put(`/roles/${adm.id}/permissions`, { permissions: ['employees.read'] }).expect(409);
    const users = (await admin.get('/users').expect(200)).body.items as { membershipId: string; email: string }[];
    const me = users.find((u) => u.email.startsWith('adm-'))!;
    await admin.post(`/users/${me.membershipId}/deactivate`).expect(409);
    await admin.put(`/users/${me.membershipId}/roles`, { roleCodes: ['HR'] }).expect(409);
  });

  it('désactivation d\'un utilisateur : effet immédiat ; révocation des sessions', async () => {
    const users = (await admin.get('/users').expect(200)).body.items as { membershipId: string; email: string }[];
    const acc = users.find((u) => u.email.startsWith('acc-'))!;
    await admin.post(`/users/${acc.membershipId}/deactivate`).expect(200);
    await accountant.get('/auth/me').expect(401);
    await accountant.get('/contracts').expect(401);
    await admin.post(`/users/${acc.membershipId}/reactivate`).expect(200);
    expect((await admin.post(`/users/${acc.membershipId}/revoke-sessions`).expect(200)).body.revoked).toBeGreaterThanOrEqual(1);
  });

  it('paramètres entreprise : validation et audit', async () => {
    await admin.patch('/company/settings', { contractAlertDays: 45, payDayOfMonth: 28 }).expect(200);
    await admin.patch('/company/settings', { payDayOfMonth: 40 }).expect(400);
    await admin.patch('/company/settings', { graceDays: 99 }).expect(400);
    await hr.get('/company/settings').expect(403);
    const audit = await admin.get('/audit?action=company.settings').expect(200);
    expect(audit.body.items.length).toBeGreaterThan(0);
    expect(audit.body.items.every((x: { companyId: string }) => x.companyId === A.id)).toBe(true);
  });

  it('audit : réservé à l\'administrateur, jamais les événements d\'une autre entreprise', async () => {
    await hr.get('/audit').expect(403);
    const all = await admin.get('/audit?pageSize=100').expect(200);
    expect(all.body.items.every((x: { companyId: string }) => x.companyId === A.id)).toBe(true);
  });
});
