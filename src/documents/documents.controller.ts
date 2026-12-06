import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res, UploadedFile, UseInterceptors, NotFoundException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { IsBoolean, IsISO8601, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Response } from 'express';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, Public, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { PrismaService } from '../database/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { DocumentsService, MAX_FILE_BYTES } from './documents.service.js';
import type { DocumentQuery, UploadMeta } from './documents.service.js';
import { PageQuery } from '../common/pagination/page.js';
import { IsIn, IsUUID } from 'class-validator';

class DocumentListQuery extends PageQuery implements Omit<DocumentQuery, keyof PageQuery> {
  @IsOptional() @IsIn(['CONTRACT', 'IDENTITY', 'DIPLOMA', 'CERTIFICATE', 'PAYSLIP', 'OTHER']) category?: string;
  @IsOptional() @IsUUID() employeeId?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsIn(['true', 'false']) archived?: string;
}

class UpdateDocumentDto {
  @IsOptional() @IsBoolean() isPublished?: boolean;
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsOptional() @IsISO8601() expiresAt?: string;
}

@Controller()
export class DocumentsController {
  constructor(private readonly docs: DocumentsService, private readonly storage: StorageService, private readonly prisma: PrismaService) {}

  @RequirePermissions(P.DOCUMENTS_MANAGE) @Post('employees/:id/documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
  upload(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: { originalname: string; size: number; buffer: Buffer } | undefined, @Body() meta: UploadMeta) {
    return this.docs.upload(c, id, file, meta);
  }

  @RequirePermissions(P.DOCUMENTS_READ) @Get('documents')
  list(@Ctx() c: AuthContext, @Query() q: DocumentListQuery) { return this.docs.list(c, q); }

  @RequirePermissions(P.DOCUMENTS_READ) @Get('employees/:id/documents')
  forEmployee(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: DocumentListQuery) { return this.docs.list(c, q, id); }

  @RequirePermissions(P.DOCUMENTS_READ) @Get('documents/:id/download-url')
  url(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.docs.downloadUrl(c, id); }

  @RequirePermissions(P.DOCUMENTS_MANAGE) @Patch('documents/:id')
  update(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateDocumentDto) { return this.docs.update(c, id, d); }

  @RequirePermissions(P.DOCUMENTS_MANAGE) @HttpCode(200) @Post('documents/:id/archive')
  archive(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.docs.archive(c, id); }

  // ========== Téléchargement local : le jeton signé (HMAC, 60 s) émis après contrôle d'accès tient lieu d'autorisation ==========
  @Public() @Get('files/download')
  async download(@Query('t') token: string | undefined, @Res() res: Response) {
    const claim = token ? this.storage.verifyLocalToken(token) : null;
    if (!claim) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Lien invalide ou expiré' });
    const meta = await this.prisma.storedFile.findUnique({ where: { storageKey: claim.key } });
    if (!meta) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Lien invalide ou expiré' });
    const body = await this.storage.read(claim.key);
    res.setHeader('Content-Type', meta.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${meta.originalName.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(body);
  }
}
