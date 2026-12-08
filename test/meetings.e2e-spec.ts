import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isoWeekday } from '../src/meetings/meeting-dates.js';
import { boot, Client, Harness, makeCompany, makeUser, tag } from './support/harness.js';

// ========== Réunion hebdomadaire : réglage, accès employé, présence, point envoyé, consultation, isolation ==========
describe('Réunions', () => {
  let h: Harness;
  let hr: Client;
  let employee: Client;
  let companyId: string;
  let employeeId: string;
  const email = `reunion-emp-${tag}@test.local`;
  const report = { activities: [{ title: 'Inventaire', detail: 'Comptage du dépôt' }], plans: [{ title: 'Livraisons', detail: 'Tournée Bobo' }] };
  const todayDay = Math.min(isoWeekday(new Date()), 6);

  beforeAll(async () => {
    h = await boot();
    companyId = (await makeCompany(h, 'reunion')).id;
    const u = await makeUser(h, 'reunion-rh', [{ companyId, role: 'HR' }]);
    hr = await Client.login(h, u.email);
    employeeId = (await h.prisma.employee.create({ data: { companyId, employeeNumber: 'R-1', firstName: 'Awa', lastName: 'Reunion', email, hireDate: new Date('2026-01-01') } })).id;
    await hr.post(`/employees/${employeeId}/account`, { temporaryPassword: 'Provisoire-1' }).expect(200);
    const temp = await Client.login(h, email, 'Provisoire-1');
    await temp.post('/auth/change-password', { currentPassword: 'Provisoire-1', newPassword: 'Definitif#Averi-1' }).expect(200);
    employee = await Client.login(h, email, 'Definitif#Averi-1');
  });
  afterAll(async () => { await h.app.close(); });

  it('sans jour choisi, aucune séance', async () => {
    expect((await employee.get('/me/meeting').expect(200)).body.items).toEqual([]);
  });

  it('le responsable choisit le jour, l\'employé marque sa présence et envoie son point', async () => {
    await employee.put('/meetings/settings', { weekday: 1 }).expect(403);
    await hr.put('/meetings/settings', { weekday: todayDay, time: '09:00' }).expect(200);
    const mine = (await employee.get('/me/meeting').expect(200)).body.items[0];
    const id = mine.meeting.id as string;
    if (mine.meeting.isToday) await employee.post(`/me/meeting/${id}/presence`).expect(200);
    await employee.put(`/me/meeting/${id}/report`, { activities: [], plans: [] }).expect(400);
    await employee.put(`/me/meeting/${id}/report`, report).expect(200);

    const list = (await hr.get(`/meetings/participations?meetingId=${id}&pageSize=10`).expect(200)).body;
    expect(list.total).toBe(1);
    const detail = (await hr.get(`/meetings/participations/${list.items[0].id}`).expect(200)).body;
    expect(detail.activities).toEqual(report.activities);
    expect(detail.plans).toEqual(report.plans);
    expect((await hr.get('/meetings').expect(200)).body.items[0].submitted).toBe(1);

    // ========== L'employé ne lit pas les points des autres ; une autre entreprise non plus ==========
    await employee.get('/meetings/participations').expect(403);
    const other = (await makeCompany(h, 'reunion-autre')).id;
    const b = await Client.login(h, (await makeUser(h, 'reunion-autre-rh', [{ companyId: other, role: 'HR' }])).email);
    await b.get(`/meetings/participations/${list.items[0].id}`).expect(404);
  });

  it('brouillon privé : saisie partielle, conservée au changement de jour, effacée à l\'envoi', async () => {
    await h.prisma.meetingParticipation.deleteMany({ where: { companyId } });
    const later = todayDay === 5 ? 6 : 5;
    await hr.put('/meetings/settings', { weekday: later }).expect(200);
    const read = async () => (await employee.get('/me/meeting').expect(200)).body.items[0];
    const id = (await read()).meeting.id as string;
    const draft = { activities: [{ title: 'Inventaire', detail: '' }], plans: [] };
    await employee.put(`/me/meeting/${id}/draft`, draft).expect(200);
    expect((await read()).participation.draft).toEqual(draft);

    // ========== Invisible pour les responsables ==========
    expect((await hr.get(`/meetings/participations?meetingId=${id}&pageSize=10`).expect(200)).body.total).toBe(0);
    await hr.get(`/meetings/participations/${(await read()).participation.id}`).expect(404);

    await hr.put('/meetings/settings', { weekday: later === 5 ? 6 : 5 }).expect(200);
    expect((await read()).participation.draft).toEqual(draft);

    await employee.put(`/me/meeting/${(await read()).meeting.id}/report`, report).expect(200);
    const sent = (await read()).participation;
    expect(sent.draft).toBeNull();
    expect(sent.submittedAt).not.toBeNull();
  });

  it('compte sans fiche : message explicite ; compte créé avec l\'adresse d\'une fiche : rattaché', async () => {
    const admin = await Client.login(h, (await makeUser(h, 'reunion-admin', [{ companyId, role: 'ADMIN' }])).email);
    const signIn = async (address: string) => {
      await admin.post('/users/invite', { email: address, firstName: 'Ange', lastName: 'Test', roleCodes: ['EMPLOYEE'], temporaryPassword: 'Provisoire-1' }).expect(201);
      const temp = await Client.login(h, address, 'Provisoire-1');
      await temp.post('/auth/change-password', { currentPassword: 'Provisoire-1', newPassword: 'Definitif#Averi-1' }).expect(200);
      return Client.login(h, address, 'Definitif#Averi-1');
    };
    const orphan = await signIn(`reunion-seul-${tag}@test.local`);
    expect((await orphan.get('/me/meeting').expect(404)).body.code).toBe('EMPLOYEE_NOT_LINKED');

    const address = `reunion-fiche-${tag}@test.local`;
    await h.prisma.employee.create({ data: { companyId, employeeNumber: 'R-2', firstName: 'Ange', lastName: 'Test', email: address, hireDate: new Date('2026-01-01') } });
    await (await signIn(address)).get('/me/meeting').expect(200);
  });

  it('refuse la présence hors du jour de la réunion', async () => {
    await hr.put('/meetings/settings', { weekday: todayDay === 1 ? 2 : 1 }).expect(200);
    await h.prisma.meetingParticipation.deleteMany({ where: { companyId } });
    const mine = (await employee.get('/me/meeting').expect(200)).body.items[0];
    if (!mine.meeting.isToday) expect((await employee.post(`/me/meeting/${mine.meeting.id}/presence`).expect(409)).body.code).toBe('NOT_MEETING_DAY');
  });
});
