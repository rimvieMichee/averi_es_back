import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import type { AuthContext } from '../common/auth-context.js';
import { AuthenticatedOnly, Ctx } from '../common/decorators/index.js';
import { PageQuery } from '../common/pagination/page.js';
import { ForbiddenException } from '@nestjs/common';
import { NotificationsService } from './notifications.service.js';

class MineQuery extends PageQuery { @IsOptional() @IsIn(['true', 'false']) unread?: string }

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  private tenant(c: AuthContext) {
    if (!c.companyId) throw new ForbiddenException({ code: 'TENANT_REQUIRED', message: 'Sélectionnez une entreprise' });
  }

  @AuthenticatedOnly() @Get()
  mine(@Ctx() c: AuthContext, @Query() q: MineQuery) { this.tenant(c); return this.notifications.mine(c, q); }

  @AuthenticatedOnly() @HttpCode(200) @Post(':id/read')
  read(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { this.tenant(c); return this.notifications.markRead(c, id); }
}
