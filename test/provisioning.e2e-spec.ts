import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, Client, Harness, makeCompany, makeUser, tag } from './support/harness.js';

// ========== Accès créés avec mot de passe provisoire, changement imposé, filtre par établissement ==========
describe('Mot de passe provisoire et établissements', () => {
  let h: Harness;
  let admin: Client;
  let companyId: string;
  const email = `provisoire-${tag}@test.local`;
  const TEMP = 'Provisoire-1';
  const NEW = 'Nouveau#MotDePasse-9';

  beforeAll(async () => {
    h = await boot();
    companyId = (await makeCompany(h, 'prov')).id;
    const a = await makeUser(h, 'prov-admin', [{ companyId, role: 'ADMIN' }]);
    admin = await Client.login(h, a.email);
  });
  afterAll(async () => { await h.app.close(); });

  it('crée un accès avec mot de passe provisoire et impose le changement côté serveur', async () => {
    await admin.post('/users/invite', { email, firstName: 'Awa', lastName: 'Test', roleCodes: ['ADMIN'], temporaryPassword: TEMP }).expect(201);
    const user = await Client.login(h, email, TEMP);
    expect((await user.get('/auth/me').expect(200)).body.mustChangePassword).toBe(true);
    expect((await user.get('/users').expect(403)).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    await user.post('/auth/change-password', { currentPassword: 'faux', newPassword: NEW }).expect(400);
    await user.post('/auth/change-password', { currentPassword: TEMP, newPassword: 'court' }).expect(400);
    await user.post('/auth/change-password', { currentPassword: TEMP, newPassword: NEW }).expect(200);
    const again = await Client.login(h, email, NEW);
    expect((await again.get('/auth/me')).body.mustChangePassword).toBe(false);
    await again.get('/users').expect(200);
  });

  it('ne remplace jamais le mot de passe d\'un compte existant', async () => {
    const other = (await makeCompany(h, 'prov-autre')).id;
    const b = await makeUser(h, 'prov-autre-admin', [{ companyId: other, role: 'ADMIN' }]);
    const res = await admin.post('/users/invite', { email: b.email, firstName: 'X', lastName: 'Y', roleCodes: ['ADMIN'], temporaryPassword: 'Pirate-Pass1' }).expect(409);
    expect(res.body.code).toBe('EMAIL_IN_USE');
    await Client.login(h, b.email);
  });

  it('filtre les données par établissement et refuse celui d\'une autre entreprise', async () => {
    const [s1, s2] = await Promise.all(['A', 'B'].map((code) => h.prisma.establishment.create({ data: { companyId, name: `Site ${code}`, code } })));
    const dep = await h.prisma.department.create({ data: { companyId, name: 'D', code: 'D' } });
    const pos = await h.prisma.position.create({ data: { companyId, title: 'P' } });
    for (const [i, site] of [s1, s1, s2].entries()) {
      const e = await h.prisma.employee.create({ data: { companyId, employeeNumber: `S-${i}`, firstName: `E${i}`, lastName: 'Site', hireDate: new Date('2026-01-01') } });
      await h.prisma.employeeAssignment.create({ data: { companyId, employeeId: e.id, establishmentId: site.id, departmentId: dep.id, positionId: pos.id, effectiveFrom: new Date('2026-01-01') } });
    }
    expect((await admin.get('/employees').expect(200)).body.total).toBe(3);
    expect((await admin.get('/employees').set('X-Establishment-Id', s1.id).expect(200)).body.total).toBe(2);
    const dash = await admin.get('/reports/dashboard').set('X-Establishment-Id', s2.id).expect(200);
    expect(dash.body.headcount.ACTIVE).toBe(1);
    expect((await admin.get('/contracts').set('X-Establishment-Id', s2.id).expect(200)).body.total).toBe(0);
    await admin.get('/payments').set('X-Establishment-Id', s1.id);
    const foreign = await h.prisma.establishment.create({ data: { companyId: (await makeCompany(h, 'prov-tiers')).id, name: 'T', code: 'T' } });
    await admin.get('/employees').set('X-Establishment-Id', foreign.id).expect(404);
  });
});
