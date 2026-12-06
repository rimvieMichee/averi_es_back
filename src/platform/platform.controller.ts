import { Controller, Get, Query } from '@nestjs/common';
import { PlatformOnly } from '../common/decorators/index.js';
import { PageQuery, paged } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';

// ========== Routes plateforme : Super Admin uniquement (CRUD complet en phase 4) ==========
@PlatformOnly()
@Controller('platform/companies')
export class PlatformController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Query() q: PageQuery) {
    const where = q.search ? { name: { contains: q.search, mode: 'insensitive' as const } } : {};
    const [items, total] = await Promise.all([
      this.prisma.company.findMany({ where, select: { id: true, name: true, ifu: true, status: true, createdAt: true }, orderBy: { name: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.company.count({ where }),
    ]);
    return paged(items, total, q, { search: q.search });
  }
}
