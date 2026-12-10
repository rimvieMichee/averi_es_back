import type { AddressInfo } from 'node:net';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, Client, Harness, makeCompany, makeUser } from './support/harness.js';

// ========== Listes de paiement : soumission, validation par le DG, cochage par la RH, compteurs et temps réel ==========
describe('Listes de paiement', () => {
  let h: Harness;
  let companyId: string;
  let hr: Client;
  let accountant: Client;
  let director: Client;
  let manager: Client;
  const emps: string[] = [];
  const month = '2026-12';

  beforeAll(async () => {
    h = await boot();
    companyId = (await makeCompany(h, 'payout')).id;
    hr = await Client.login(h, (await makeUser(h, 'payout-hr', [{ companyId, role: 'HR' }])).email);
    accountant = await Client.login(h, (await makeUser(h, 'payout-acc', [{ companyId, role: 'ACCOUNTANT' }])).email);
    director = await Client.login(h, (await makeUser(h, 'payout-dg', [{ companyId, role: 'DIRECTOR' }])).email);
    manager = await Client.login(h, (await makeUser(h, 'payout-mgr', [{ companyId, role: 'MANAGER' }])).email);
    for (const [i, salary] of ['150000', '200000', '90000'].entries()) {
      const e = await h.prisma.employee.create({ data: { companyId, employeeNumber: `P-${i}`, firstName: `Emp${i}`, lastName: 'Paie', hireDate: new Date('2026-01-01') } });
      await h.prisma.salaryHistory.create({ data: { companyId, employeeId: e.id, baseSalary: salary, effectiveFrom: new Date('2026-01-01') } });
      emps.push(e.id);
    }
  });
  afterAll(async () => { await h.app.close(); });

  it('la liste proposée reprend les employés et leur salaire ; un manager n\'y a pas accès', async () => {
    const r = (await accountant.get(`/payouts/candidates?month=${month}`).expect(200)).body;
    const mine = r.items.filter((i: { employeeNumber: string }) => i.employeeNumber.startsWith('P-'));
    expect(mine.map((i: { baseSalary: string }) => i.baseSalary).sort()).toEqual(['150000', '200000', '90000']);
    await manager.get(`/payouts/candidates?month=${month}`).expect(403);
    await manager.get('/payouts').expect(403);
  });

  let id: string;
  it('la comptable envoie une liste avec un montant modifié : elle attend la validation', async () => {
    await accountant.post('/payouts', { month, lines: [{ employeeId: emps[0], amount: '0' }] }).expect(400);
    await accountant.post('/payouts', { month, lines: [{ employeeId: emps[0], amount: '1' }, { employeeId: emps[0], amount: '2' }] }).expect(400);
    const created = (await accountant.post('/payouts', { month, note: 'Paie de décembre', lines: [{ employeeId: emps[0], amount: '140000' }, { employeeId: emps[1], amount: '200000' }, { employeeId: emps[2], amount: '90000' }] }).expect(201)).body;
    expect(created.status).toBe('PENDING_VALIDATION');
    id = created.id;
    const one = (await director.get(`/payouts/${id}`).expect(200)).body;
    const line = one.lines.find((l: { employeeId: string }) => l.employeeId === emps[0]);
    expect(line).toMatchObject({ baseSalary: '150000', amount: '140000' });
  });

  it('un employé ne peut pas figurer dans deux listes actives du même mois', async () => {
    await hr.post('/payouts', { month, lines: [{ employeeId: emps[0], amount: '10' }] }).expect(409);
  });

  it('créée par la comptable : sa validation est déjà acquise, il en manque deux ; rien à cocher avant', async () => {
    const one = (await director.get(`/payouts/${id}`).expect(200)).body;
    expect(one.approvals.map((a: { capacity: string; by: string | null }) => [a.capacity, !!a.by])).toEqual([['COMPANY', false], ['HR', false], ['ACCOUNTING', true]]);
    expect(one).toMatchObject({ canValidate: true, canReject: true });
    expect((await accountant.get(`/payouts/${id}`).expect(200)).body.canValidate).toBe(false);
    await accountant.post(`/payouts/${id}/validate`).expect(409);
    await manager.post(`/payouts/${id}/validate`).expect(403);
    await hr.post(`/payouts/${id}/mark`, { paid: true }).expect(409);
    expect((await director.get('/badges').expect(200)).body.payouts).toBe(1);
    expect((await hr.get('/badges').expect(200)).body.payouts).toBe(1);
    expect((await accountant.get('/badges').expect(200)).body.payouts).toBe(0);
  });

  it('les trois doivent valider : après le DG la liste reste en attente, après la RH elle est validée', async () => {
    const first = (await director.post(`/payouts/${id}/validate`).expect(200)).body;
    expect(first).toMatchObject({ status: 'PENDING_VALIDATION', missing: ['Responsable RH'] });
    await director.post(`/payouts/${id}/validate`).expect(409);
    await hr.post(`/payouts/${id}/mark`, { paid: true }).expect(409);
    expect((await hr.post(`/payouts/${id}/validate`).expect(200)).body.status).toBe('VALIDATED');
    expect((await accountant.get('/badges').expect(200)).body.notifications).toBeGreaterThan(0);
  });

  it('la RH coche tout le monde ; l\'employé le voit dans ses paiements', async () => {
    await hr.post(`/payouts/${id}/mark`, { paid: true }).expect(200);
    const one = (await hr.get(`/payouts/${id}`).expect(200)).body;
    expect(one.lines.every((l: { paidAt: string | null }) => l.paidAt)).toBe(true);
    expect((await hr.get('/badges').expect(200)).body.payouts).toBe(0);
    const list = (await hr.get(`/payouts?month=${month}`).expect(200)).body.items[0];
    expect(list).toMatchObject({ count: 3, paidCount: 3, total: '430000', approvedCount: 3 });
    const email = `payout-emp-${Date.now()}@test.local`;
    await h.prisma.employee.update({ where: { id: emps[0] }, data: { email } });
    await hr.post(`/employees/${emps[0]}/account`, { temporaryPassword: 'Provisoire-1' }).expect(200);
    const temp = await Client.login(h, email, 'Provisoire-1');
    await temp.post('/auth/change-password', { currentPassword: 'Provisoire-1', newPassword: 'Definitif#Averi-1' }).expect(200);
    const emp = await Client.login(h, email, 'Definitif#Averi-1');
    const mine = (await emp.get('/me/payments').expect(200)).body.items;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ amount: '140000', payroll: { period: { year: 2026, month: 12 } } });
  });

  it('la RH décoche une ligne', async () => {
    const one = (await hr.get(`/payouts/${id}`).expect(200)).body;
    await hr.post(`/payouts/${id}/mark`, { paid: false, lineIds: [one.lines[0].id] }).expect(200);
    expect((await hr.get(`/payouts/${id}`).expect(200)).body.lines.filter((l: { paidAt: string | null }) => l.paidAt)).toHaveLength(2);
  });

  it('un seul refus rejette la liste ; libère les employés ; si les trois rôles sont réunis chez l\'émetteur, la liste est validée d\'office', async () => {
    const other = '2027-01';
    const l = (await hr.post('/payouts', { month: other, lines: [{ employeeId: emps[0], amount: '5000' }] }).expect(201)).body;
    await director.post(`/payouts/${l.id}/reject`, { reason: 'Montant à revoir' }).expect(200);
    expect((await hr.get(`/payouts/${l.id}`).expect(200)).body.status).toBe('REJECTED');
    const again = (await hr.post('/payouts', { month: other, lines: [{ employeeId: emps[0], amount: '5000' }] }).expect(201)).body;
    expect(again.status).toBe('PENDING_VALIDATION');
    // ========== Un compte cumulant les trois rôles : une seule personne suffit (petite entreprise) ==========
    const solo = await makeUser(h, 'payout-solo', [{ companyId, role: 'DIRECTOR' }]);
    const ms = await h.prisma.companyMembership.findFirstOrThrow({ where: { companyId, userId: solo.id } });
    for (const code of ['HR', 'ACCOUNTANT']) {
      const role = await h.prisma.role.findUniqueOrThrow({ where: { companyId_code: { companyId, code } } });
      await h.prisma.membershipRole.create({ data: { companyId, membershipId: ms.id, roleId: role.id } });
    }
    const one = await Client.login(h, solo.email);
    const done = (await one.post('/payouts', { month: '2027-03', lines: [{ employeeId: emps[2], amount: '5000' }] }).expect(201)).body;
    expect(done.status).toBe('VALIDATED');
  });

  it('WebSocket : un ticket valide donne accès aux événements, un faux ticket est refusé', async () => {
    await h.app.listen(0);
    const { port } = h.app.getHttpServer().address() as AddressInfo;
    const url = `http://127.0.0.1:${port}`;
    const bad = io(url, { path: '/api/v1/socket.io', auth: { ticket: 'faux' }, transports: ['websocket'], reconnection: false });
    await new Promise<void>((ok) => bad.on('disconnect', () => ok()));
    const { ticket } = (await director.get('/realtime/ticket').expect(200)).body;
    const sock = io(url, { path: '/api/v1/socket.io', auth: { ticket }, transports: ['websocket'], reconnection: false });
    await new Promise<void>((ok) => sock.on('connect', () => ok()));
    await new Promise((r) => setTimeout(r, 200));
    const got = new Promise<void>((ok) => sock.on('badges', () => ok()));
    await accountant.post('/payouts', { month: '2027-02', lines: [{ employeeId: emps[1], amount: '1000' }] }).expect(201);
    await got;
    sock.close();
  });
});
