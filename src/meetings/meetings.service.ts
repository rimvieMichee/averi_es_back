import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { today } from '../common/dates.js';
import { conflict, notFound, notLinked } from '../common/errors.js';
import { paged } from '../common/pagination/page.js';
import { siteEmployee } from '../common/site.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { meetingPeriods, nextOccurrence } from './meeting-dates.js';
import type { MeetingReportDto, MeetingSettingsDto, ParticipationListQuery } from './meetings.dto.js';

const EMPLOYEE = { select: { employeeNumber: true, firstName: true, lastName: true } } as const;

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
    await this.prisma.$transaction([
      this.prisma.companySettings.upsert({ where: { companyId }, update: data, create: { companyId, ...data } }),
      // ========== Les séances à venir sans aucune participation suivent le nouveau jour ==========
      this.prisma.meeting.deleteMany({ where: { companyId, date: { gte: today() }, participations: { none: {} } } }),
    ]);
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'meeting.settings', resourceType: 'Company', resourceId: companyId, metadata: { weekday: dto.weekday } });
    return this.settings(ctx);
  }

  // ========== La séance courante (aujourd'hui ou à venir) est créée à la première consultation ==========
  private async current(companyId: string) {
    const s = await this.prisma.companySettings.findUnique({ where: { companyId } });
    if (!s?.meetingWeekday) return null;
    const date = nextOccurrence(s.meetingWeekday, today());
    const meeting = await this.prisma.meeting.upsert({
      where: { companyId_date: { companyId, date } }, update: {}, create: { companyId, date, ...meetingPeriods(date) },
    });
    return { ...meeting, time: s.meetingTime, isToday: date.getTime() === today().getTime() };
  }

  // ========== Responsables : les 12 dernières séances avec le nombre de présents et de points reçus ==========
  async sessions(ctx: AuthContext) {
    const companyId = ctx.companyId!;
    const current = await this.current(companyId);
    const meetings = await this.prisma.meeting.findMany({ where: { companyId }, orderBy: { date: 'desc' }, take: 12 });
    const employee = siteEmployee(ctx);
    const [headcount, rows] = await Promise.all([
      this.prisma.employee.count({ where: { companyId, status: { not: 'EXITED' }, ...employee } }),
      this.prisma.meetingParticipation.findMany({ where: { companyId, meetingId: { in: meetings.map((m) => m.id) }, employee }, select: { meetingId: true, presentAt: true, submittedAt: true } }),
    ]);
    return {
      headcount,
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

  async participation(ctx: AuthContext, id: string) {
    const row = await this.prisma.meetingParticipation.findFirst({ where: { id, companyId: ctx.companyId! }, include: { employee: EMPLOYEE, meeting: true } });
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
    const meeting = await this.current(e.companyId);
    const participation = meeting ? await this.prisma.meetingParticipation.findUnique({ where: { meetingId_employeeId: { meetingId: meeting.id, employeeId: e.id } } }) : null;
    return { meeting, participation };
  }

  private async open(ctx: AuthContext, meetingId: string) {
    const e = await this.me(ctx);
    const current = await this.current(e.companyId);
    if (!current || current.id !== meetingId) throw conflict('MEETING_CLOSED', 'Cette séance n\'est plus ouverte');
    return { e, current };
  }

  async markPresent(ctx: AuthContext, meetingId: string) {
    const { e, current } = await this.open(ctx, meetingId);
    if (!current.isToday) throw conflict('NOT_MEETING_DAY', 'La présence se marque le jour de la réunion');
    const key = { meetingId_employeeId: { meetingId, employeeId: e.id } };
    const row = await this.prisma.meetingParticipation.upsert({ where: key, update: {}, create: { companyId: e.companyId, meetingId, employeeId: e.id } });
    // ========== La première heure de présence est conservée ==========
    if (!row.presentAt) await this.prisma.meetingParticipation.update({ where: key, data: { presentAt: new Date() } });
    return this.mine(ctx);
  }

  async submit(ctx: AuthContext, meetingId: string, dto: MeetingReportDto) {
    const { e } = await this.open(ctx, meetingId);
    const clean = (items: MeetingReportDto['activities']) => items.map((i) => ({ title: i.title.trim(), detail: i.detail.trim() }));
    const data = { activities: clean(dto.activities), plans: clean(dto.plans), submittedAt: new Date() };
    await this.prisma.meetingParticipation.upsert({
      where: { meetingId_employeeId: { meetingId, employeeId: e.id } }, update: data, create: { companyId: e.companyId, meetingId, employeeId: e.id, ...data },
    });
    await this.audit.log({ actorId: ctx.userId, companyId: e.companyId, action: 'meeting.report', resourceType: 'Meeting', resourceId: meetingId });
    return this.mine(ctx);
  }
}
