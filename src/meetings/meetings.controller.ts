import { Body, Controller, Header, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { MeetingDraftDto, MeetingReportDto, MeetingSettingsDto, ParticipationListQuery, SessionsQuery } from './meetings.dto.js';
import { MeetingsService } from './meetings.service.js';

// ========== Réunions : vue des responsables (DG, RH, administrateur) ==========
@Controller('meetings')
export class MeetingsController {
  constructor(private readonly meetings: MeetingsService) {}

  @RequirePermissions(P.MEETINGS_READ) @Get() sessions(@Ctx() c: AuthContext, @Query() q: SessionsQuery) { return this.meetings.sessions(c, q); }
  @RequirePermissions(P.MEETINGS_READ) @Get('settings') settings(@Ctx() c: AuthContext) { return this.meetings.settings(c); }
  @RequirePermissions(P.MEETINGS_MANAGE) @Put('settings') update(@Ctx() c: AuthContext, @Body() d: MeetingSettingsDto) { return this.meetings.updateSettings(c, d); }
  @RequirePermissions(P.MEETINGS_READ) @Get('participations') list(@Ctx() c: AuthContext, @Query() q: ParticipationListQuery) { return this.meetings.participations(c, q); }
  @RequirePermissions(P.MEETINGS_READ) @Get(':id/export') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="reunion.csv"')
  exportCsv(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.meetings.exportCsv(c, id); }
  @RequirePermissions(P.MEETINGS_READ) @Get('participations/:id') one(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.meetings.participation(c, id); }
}

// ========== Réunions : espace employé ==========
@RequirePermissions(P.SELF_READ)
@Controller('me/meeting')
export class MyMeetingController {
  constructor(private readonly meetings: MeetingsService) {}

  @Get() mine(@Ctx() c: AuthContext) { return this.meetings.mine(c); }
  @HttpCode(200) @Post(':id/presence') presence(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.meetings.markPresent(c, id); }
  @Put(':id/draft') draft(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: MeetingDraftDto) { return this.meetings.saveDraft(c, id, d); }
  @Put(':id/report') report(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: MeetingReportDto) { return this.meetings.submit(c, id, d); }
}
