import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { addDaysUTC, today } from '../common/dates.js';
import { conflict, notFound, notLinked } from '../common/errors.js';
import { paged } from '../common/pagination/page.js';
import { siteEmployee } from '../common/site.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { isoWeekday, meetingPeriods, nextOccurrence } from './meeting-dates.js';
import { toCsv } from '../reports/reports.service.js';
import type { MeetingDraftDto, MeetingReportDto, MeetingSettingsDto, ParticipationListQuery, SessionsQuery } from './meetings.dto.js';

const EMPLOYEE = { select: { employeeNumber: true, firstName: true, lastName: true } } as const;
// ========== Les responsables ne voient que les présences et les points envoyés, jamais un brouillon ==========
const VISIBLE: Prisma.MeetingParticipationWhereInput = { OR: [{ presentAt: { not: null } }, { submittedAt: { not: null } }] };
const clean = (items: { title: string; detail: string }[]) => items.map((i) => ({ title: i.title.trim(), detail: i.detail.trim() }));

@Injectable()
export class MeetingsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async settings(ctx: AuthContext) {
    const s = await this.prisma.companySettings.findUnique({ where: { companyId: ctx.companyId! } });
    return { weekday: s?.meetingWeekday ?? null, time: s?.meetingTime ?? null };
  }

  async updateSettings(ctx: AuthContext, dto: MeetingSettingsDto) {
    const companyId = ctx.companyId!;
    const data = { meetingWeekday: dto.weekday, meetingTime: dto.time ?? null };
    await this.prisma.$transaction(async (tx) => {
      await tx.companySettings.upsert({ where: { companyId }, update: data, create: { companyId, ...data } });
      // ========== Séances à venir sans présence ni point envoyé : les vides disparaissent, celle qui porte des brouillons change de date ==========
      const pending = await tx.meeting.findMany({
        where: { companyId, date: { gte: today() }, participations: { none: VISIBLE } },
        orderBy: { date: 'asc' }, include: { _count: { select: { participations: true } } },
      });
      await tx.meeting.deleteMany({ where: { companyId, id: { in: pending.filter((m) => !m._count.participations).map((m) => m.id) } } });
      const drafted = pending.find((m) => m._count.participations && isoWeekday(m.date) !== dto.weekday);
      const date = nextOccurrence(dto.weekday, today());
      if (drafted && !(await tx.meeting.findUnique({ where: { companyId_date: { companyId, date } } }))) {
        await tx.meeting.update({ where: { id: drafted.id }, data: { date, ...meetingPeriods(date) } });
      }
    });
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'meeting.settings', resourceType: 'Company', resourceId: companyId, metadata: { weekday: dto.weekday } });
    return this.settings(ctx);
  }

  // ========== Les séances sont créées à la première consultation ==========
  private async session(companyId: string, date: Date, time: string | null) {
    const meeting = await this.prisma.meeting.upsert({
      where: { companyId_date: { companyId, date } }, update: {}, create: { companyId, date, ...meetingPeriods(date) },
    });
    return { ...meeting, time, isToday: date.getTime() === today().getTime() };
  }

  // ========== Séance courante : aujourd'hui ou à venir ==========
  private async current(companyId: string) {
    const s = await this.prisma.companySettings.findUnique({ where: { companyId } });
    return s?.meetingWeekday ? this.session(companyId, nextOccurrence(s.meetingWeekday, today()), s.meetingTime) : null;
  }

  // ========== Séances ouvertes à la saisie : la courante, plus la suivante le jour J pour préparer dès maintenant ==========
  private async openSessions(companyId: string) {
    const current = await this.current(companyId);
    if (!current) return [];
    return current.isToday ? [current, await this.session(companyId, addDaysUTC(current.date, 7), current.time)] : [current];
  }

  // ========== Responsables : les séances d'un mois, avec présents et points reçus ==========
  async sessions(ctx: AuthContext, q: SessionsQuery) {
    const companyId = ctx.companyId!;
    const current = await this.current(companyId);
    const now = today();
    const year = q.year ?? now.getUTCFullYear();
    const month = q.month ?? now.getUTCMonth() + 1;
    // ========== La séance préparée à l'avance par les employés n'apparaît qu'à son tour ==========
    const upTo = current ? { lte: current.date } : {};
    const [meetings, all] = await Promise.all([
      this.prisma.meeting.findMany({
        where: { companyId, date: { gte: new Date(Date.UTC(year, month - 1, 1)), lt: new Date(Date.UTC(year, month, 1)), ...upTo } }, orderBy: { date: 'asc' },
      }),
      this.prisma.meeting.findMany({ where: { companyId, date: upTo }, select: { date: true } }),
    ]);
    const years = [...new Set([...all.map((m) => m.date.getUTCFullYear()), now.getUTCFullYear(), year])].sort((a, b) => b - a);
    const employee = siteEmployee(ctx);
    const [headcount, rows] = await Promise.all([
      this.prisma.employee.count({ where: { companyId, status: { not: 'EXITED' }, ...employee } }),
      this.prisma.meetingParticipation.findMany({ where: { companyId, meetingId: { in: meetings.map((m) => m.id) }, employee }, select: { meetingId: true, presentAt: true, submittedAt: true } }),
    ]);
    return {
      headcount, year, month, years,
      currentId: current?.id ?? null,
      items: meetings.map((m) => ({
        id: m.id, date: m.date, activityFrom: m.activityFrom, activityTo: m.activityTo,
        present: rows.filter((r) => r.meetingId === m.id && r.presentAt).length,
        submitted: rows.filter((r) => r.meetingId === m.id && r.submittedAt).length,
      })),
    };
  }

  async participations(ctx: AuthContext, q: ParticipationListQuery) {
    const where: Prisma.MeetingParticipationWhereInput = {
      companyId: ctx.companyId!,
      ...(q.meetingId ? { meetingId: q.meetingId } : {}),
      AND: [
        { employee: siteEmployee(ctx) },
        VISIBLE,
        q.search ? { employee: { OR: [{ lastName: { contains: q.search, mode: 'insensitive' } }, { firstName: { contains: q.search, mode: 'insensitive' } }, { employeeNumber: { contains: q.search, mode: 'insensitive' } }] } } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.meetingParticipation.findMany({
        where, orderBy: [{ meeting: { date: 'desc' } }, { updatedAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: { id: true, presentAt: true, submittedAt: true, employee: EMPLOYEE, meeting: { select: { date: true } } },
      }),
      this.prisma.meetingParticipation.count({ where }),
    ]);
    return paged(rows, total, q, { meetingId: q.meetingId, search: q.search });
  }

  // ========== Export d'une séance : un employé par ligne, présence et points envoyés (jamais les brouillons) ==========
  async exportCsv(ctx: AuthContext, id: string) {
    const meeting = await this.prisma.meeting.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!meeting) throw notFound();
    const rows = await this.prisma.meetingParticipation.findMany({
      where: { companyId: ctx.companyId!, meetingId: id, AND: [{ employee: siteEmployee(ctx) }, VISIBLE] },
      orderBy: { employee: { lastName: 'asc' } }, omit: { draft: true, draftSavedAt: true }, include: { employee: EMPLOYEE },
    });
    const items = (v: unknown) => (Array.isArray(v) ? (v as { title: string; detail: string }[]).map((i) => (i.detail ? `${i.title} : ${i.detail}` : i.title)).join(' | ') : '');
    const when = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : '');
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'export.meeting', resourceType: 'Meeting', resourceId: id });
    return toCsv([
      ['Réunion', 'Matricule', 'Nom', 'Prénom', 'Présent le (UTC)', 'Point envoyé le (UTC)', 'Activités de la semaine', 'Perspectives'],
      ...rows.map((r) => [meeting.date.toISOString().slice(0, 10), r.employee.employeeNumber, r.employee.lastName, r.employee.firstName, when(r.presentAt), when(r.submittedAt), items(r.activities), items(r.plans)]),
    ]);
  }

  async participation(ctx: AuthContext, id: string) {
    const row = await this.prisma.meetingParticipation.findFirst({
      where: { id, companyId: ctx.companyId!, ...VISIBLE }, omit: { draft: true, draftSavedAt: true }, include: { employee: EMPLOYEE, meeting: true },
    });
    if (!row) throw notFound();
    return row;
  }

  // ========== Espace employé : l'employé est TOUJOURS déduit du compte connecté ==========
  private async me(ctx: AuthContext) {
    const e = await this.prisma.employee.findFirst({ where: { companyId: ctx.companyId!, userId: ctx.userId } });
    if (!e) throw notLinked();
    return e;
  }

  async mine(ctx: AuthContext) {
    const e = await this.me(ctx);
    const sessions = await this.openSessions(e.companyId);
    const rows = await this.prisma.meetingParticipation.findMany({ where: { companyId: e.companyId, employeeId: e.id, meetingId: { in: sessions.map((m) => m.id) } } });
    return { items: sessions.map((meeting) => ({ meeting, participation: rows.find((r) => r.meetingId === meeting.id) ?? null })) };
  }

  private async open(ctx: AuthContext, meetingId: string) {
    const e = await this.me(ctx);
    const meeting = (await this.openSessions(e.companyId)).find((m) => m.id === meetingId);
    if (!meeting) throw conflict('MEETING_CLOSED', 'Cette séance n\'est plus ouverte');
    return { e, meeting };
  }

  async markPresent(ctx: AuthContext, meetingId: string) {
    const { e, meeting } = await this.open(ctx, meetingId);
    if (!meeting.isToday) throw conflict('NOT_MEETING_DAY', 'La présence se marque le jour de la réunion');
    const key = { meetingId_employeeId: { meetingId, employeeId: e.id } };
    const row = await this.prisma.meetingParticipation.upsert({ where: key, update: {}, create: { companyId: e.companyId, meetingId, employeeId: e.id } });
    // ========== La première heure de présence est conservée ==========
    if (!row.presentAt) await this.prisma.meetingParticipation.update({ where: key, data: { presentAt: new Date() } });
    return this.mine(ctx);
  }

  // ========== Brouillon : le point déjà envoyé reste tel quel tant que l'employé ne le renvoie pas ==========
  async saveDraft(ctx: AuthContext, meetingId: string, dto: MeetingDraftDto) {
    const { e } = await this.open(ctx, meetingId);
    const data = { draft: { activities: clean(dto.activities), plans: clean(dto.plans) }, draftSavedAt: new Date() };
    await this.prisma.meetingParticipation.upsert({
      where: { meetingId_employeeId: { meetingId, employeeId: e.id } }, update: data, create: { companyId: e.companyId, meetingId, employeeId: e.id, ...data },
    });
    return this.mine(ctx);
  }

  async submit(ctx: AuthContext, meetingId: string, dto: MeetingReportDto) {
    const { e } = await this.open(ctx, meetingId);
    const data = { activities: clean(dto.activities), plans: clean(dto.plans), submittedAt: new Date(), draft: Prisma.DbNull, draftSavedAt: null };
    await this.prisma.meetingParticipation.upsert({
      where: { meetingId_employeeId: { meetingId, employeeId: e.id } }, update: data, create: { companyId: e.companyId, meetingId, employeeId: e.id, ...data },
    });
    await this.audit.log({ actorId: ctx.userId, companyId: e.companyId, action: 'meeting.report', resourceType: 'Meeting', resourceId: meetingId });
    return this.mine(ctx);
  }
}
