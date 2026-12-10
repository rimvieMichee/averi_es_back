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
    const when = new Date(mine.meeting.date);
    const month = (await hr.get(`/meetings?year=${when.getUTCFullYear()}&month=${when.getUTCMonth() + 1}`).expect(200)).body;
    expect(month.items.find((m: { id: string }) => m.id === id).submitted).toBe(1);
    expect(month.years).toContain(month.year);
    // ========== Un autre mois ne contient pas cette séance ==========
    expect((await hr.get(`/meetings?year=${month.year - 1}&month=1`).expect(200)).body.items).toEqual([]);
    await hr.get('/meetings?month=13').expect(400);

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

  it('nouvel utilisateur : fiche choisie dans la liste ; compte externe relié ensuite', async () => {
    const admin = await Client.login(h, (await makeUser(h, 'reunion-admin', [{ companyId, role: 'ADMIN' }])).email);
    const make = (employeeNumber: string) => h.prisma.employee.create({ data: { companyId, employeeNumber, firstName: 'Ange', lastName: 'Test', hireDate: new Date('2026-01-01') } });
    const invite = (address: string, extra: object) => admin.post('/users/invite', { email: address, firstName: 'Ange', lastName: 'Test', temporaryPassword: 'Provisoire-1', ...extra });
    const signIn = async (address: string) => {
      const temp = await Client.login(h, address, 'Provisoire-1');
      await temp.post('/auth/change-password', { currentPassword: 'Provisoire-1', newPassword: 'Definitif#Averi-1' }).expect(200);
      return Client.login(h, address, 'Definitif#Averi-1');
    };

    // ========== Le rôle Employé exige une fiche ; la fiche choisie est reliée et ne peut plus l'être ==========
    expect((await invite(`reunion-sans-${tag}@test.local`, { roleCodes: ['EMPLOYEE'] }).expect(400)).body.code).toBe('EMPLOYEE_REQUIRED');
    const file = await make('R-2');
    const chosen = `reunion-choix-${tag}@test.local`;
    await invite(chosen, { roleCodes: ['EMPLOYEE'], employeeId: file.id }).expect(201);
    await (await signIn(chosen)).get('/me/meeting').expect(200);
    await invite(`reunion-double-${tag}@test.local`, { roleCodes: ['EMPLOYEE'], employeeId: file.id }).expect(409);

    const external = `reunion-externe-${tag}@test.local`;
    await invite(external, { roleCodes: ['ACCOUNTANT'] }).expect(201);
    const users = (await admin.get(`/users?search=${external}`).expect(200)).body;
    expect(users.items[0].employee).toBeNull();
    const later = await make('R-3');
    expect((await admin.get('/users/linkable-employees').expect(200)).body.map((e: { id: string }) => e.id)).toContain(later.id);
    await admin.post(`/users/${users.items[0].membershipId}/link-employee`, { employeeId: later.id }).expect(200);
    await (await signIn(external)).get('/me/meeting').expect(200);
  });

  it('compte Employé sans fiche : message explicite', async () => {
    const orphan = await Client.login(h, (await makeUser(h, 'reunion-orphelin', [{ companyId, role: 'EMPLOYEE' }])).email);
    expect((await orphan.get('/me/meeting').expect(404)).body.code).toBe('EMPLOYEE_NOT_LINKED');
  });

  it('export CSV d\'une séance : points envoyés, jamais les brouillons ; réservé aux responsables', async () => {
    const d = new Date(Date.UTC(2026, 0, 5));
    const meeting = await h.prisma.meeting.create({ data: { companyId, date: d, activityFrom: d, activityTo: d, planFrom: d, planTo: d } });
    await h.prisma.meetingParticipation.create({ data: { companyId, meetingId: meeting.id, employeeId, submittedAt: new Date(), activities: report.activities, plans: report.plans, draft: { activities: [{ title: 'SECRET-BROUILLON', detail: '' }], plans: [] } } });
    const csv = (await hr.get(`/meetings/${meeting.id}/export`).expect(200)).text;
    expect(csv).toContain('Inventaire : Comptage du dépôt');
    expect(csv).toContain('Livraisons : Tournée Bobo');
    expect(csv).not.toContain('SECRET-BROUILLON');
    await employee.get(`/meetings/${meeting.id}/export`).expect(403);
  });

  it('refuse la présence hors du jour de la réunion', async () => {
    await hr.put('/meetings/settings', { weekday: todayDay === 1 ? 2 : 1 }).expect(200);
    await h.prisma.meetingParticipation.deleteMany({ where: { companyId } });
    const mine = (await employee.get('/me/meeting').expect(200)).body.items[0];
    if (!mine.meeting.isToday) expect((await employee.post(`/me/meeting/${mine.meeting.id}/presence`).expect(409)).body.code).toBe('NOT_MEETING_DAY');
  });
});
