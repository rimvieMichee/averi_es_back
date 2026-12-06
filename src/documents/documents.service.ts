import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { parseDay } from '../common/dates.js';
import { conflict, notFound } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { MAX_FILE_BYTES, StorageService } from '../storage/storage.service.js';

const CATEGORIES = ['CONTRACT', 'IDENTITY', 'DIPLOMA', 'CERTIFICATE', 'PAYSLIP', 'OTHER'] as const;
type Category = (typeof CATEGORIES)[number];
export { MAX_FILE_BYTES };

export interface UploadMeta { category?: string; title?: string; isSensitive?: string; isPublished?: string; expiresAt?: string; contractId?: string }
export interface DocumentQuery extends PageQuery { category?: string; employeeId?: string; from?: string; to?: string; archived?: string }

@Injectable()
export class DocumentsService {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService, private readonly audit: AuditService) {}

  // ========== Dépôt : contrôle du contenu réel, stockage privé, métadonnées en base ==========
  async upload(ctx: AuthContext, employeeId: string, file: { originalname: string; size: number; buffer: Buffer } | undefined, meta: UploadMeta) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Fichier requis (champ "file")' });
    const category = (meta.category ?? 'OTHER').toUpperCase() as Category;
    if (!CATEGORIES.includes(category)) throw new BadRequestException({ code: 'BAD_CATEGORY', message: 'Catégorie invalide' });
    const employee = await this.prisma.employee.findFirst({ where: { id: employeeId, companyId: ctx.companyId! }, select: { id: true } });
    if (!employee) throw notFound();
    if (meta.contractId) {
      const c = await this.prisma.employmentContract.findFirst({ where: { id: meta.contractId, companyId: ctx.companyId!, employeeId }, select: { id: true } });
      if (!c) throw notFound();
    }
    const { mime, safeName } = this.storage.validate(file);
    const key = `${ctx.companyId}/${category.toLowerCase()}/${randomUUID()}`;
    await this.storage.put(key, file.buffer, mime);
    const doc = await this.prisma.$transaction(async (tx) => {
      const stored = await tx.storedFile.create({
        data: { companyId: ctx.companyId!, storageKey: key, originalName: safeName, mimeType: mime, sizeBytes: file.size, sha256: createHash('sha256').update(file.buffer).digest('hex'), category, uploadedById: ctx.userId },
      });
      const d = await tx.employeeDocument.create({
        data: {
          companyId: ctx.companyId!, employeeId, fileId: stored.id, category, title: meta.title?.slice(0, 150) || safeName,
          isSensitive: meta.isSensitive === 'true' || category === 'IDENTITY', isPublished: meta.isPublished === 'true',
          expiresAt: meta.expiresAt ? parseDay(meta.expiresAt, 'expiresAt') : null,
        },
      });
      if (meta.contractId) await tx.employmentContract.update({ where: { id: meta.contractId }, data: { fileId: stored.id } });
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId, eventType: 'DOCUMENT_ADDED', payload: { documentId: d.id, category }, actorId: ctx.userId } });
      return d;
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'document.upload', resourceType: 'EmployeeDocument', resourceId: doc.id, metadata: { category } });
    return this.view(doc);
  }

  async list(ctx: AuthContext, q: DocumentQuery, employeeId?: string) {
    const where: Prisma.EmployeeDocumentWhereInput = {
      companyId: ctx.companyId!,
      archivedAt: q.archived === 'true' ? { not: null } : null,
      ...(employeeId ?? q.employeeId ? { employeeId: employeeId ?? q.employeeId } : {}),
      ...(q.category ? { category: q.category.toUpperCase() as Category } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
      ...(q.search ? { title: { contains: q.search, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.employeeDocument.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { file: { select: { originalName: true, mimeType: true, sizeBytes: true } }, employee: { select: { id: true, employeeNumber: true, firstName: true, lastName: true } } },
      }),
      this.prisma.employeeDocument.count({ where }),
    ]);
    return paged(rows.map((r) => this.view(r)), total, q, { category: q.category, employeeId: employeeId ?? q.employeeId });
  }

  // ========== URL signée courte, émise après contrôle d'accès ; téléchargement des documents sensibles tracé ==========
  async downloadUrl(ctx: AuthContext, id: string) {
    const doc = await this.prisma.employeeDocument.findFirst({ where: { id, companyId: ctx.companyId! }, include: { file: true } });
    if (!doc) throw notFound();
    const url = await this.storage.signedUrl(doc.file.storageKey, doc.file.originalName, 60);
    if (doc.isSensitive || doc.category === 'IDENTITY' || doc.category === 'CONTRACT') {
      await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'document.download', resourceType: 'EmployeeDocument', resourceId: id, metadata: { category: doc.category } });
    }
    return { url, expiresInSeconds: 60 };
  }

  async update(ctx: AuthContext, id: string, dto: { isPublished?: boolean; title?: string; expiresAt?: string }) {
    const d = await this.prisma.employeeDocument.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!d) throw notFound();
    if (d.archivedAt) throw conflict('ARCHIVED', 'Document archivé');
    const u = await this.prisma.employeeDocument.update({ where: { id }, data: { isPublished: dto.isPublished, title: dto.title, expiresAt: dto.expiresAt ? parseDay(dto.expiresAt) : undefined } });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'document.update', resourceType: 'EmployeeDocument', resourceId: id, metadata: { fields: Object.keys(dto) } });
    return this.view(u);
  }

  // ========== Archivage (jamais de suppression immédiate : politique de rétention) ==========
  async archive(ctx: AuthContext, id: string) {
    const d = await this.prisma.employeeDocument.findFirst({ where: { id, companyId: ctx.companyId! } });
    if (!d) throw notFound();
    await this.prisma.employeeDocument.update({ where: { id }, data: { archivedAt: new Date(), isPublished: false } });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'document.archive', resourceType: 'EmployeeDocument', resourceId: id });
    return { ok: true };
  }

  // ========== Documents publiés d'un employé (espace employé) : propriété vérifiée par l'appelant ==========
  publishedFor(companyId: string, employeeId: string) {
    return this.prisma.employeeDocument.findMany({
      where: { companyId, employeeId, isPublished: true, archivedAt: null },
      select: { id: true, title: true, category: true, createdAt: true, file: { select: { originalName: true, sizeBytes: true } } }, orderBy: { createdAt: 'desc' },
    });
  }

  async publishedDownload(companyId: string, employeeId: string, id: string, actorId: string) {
    const doc = await this.prisma.employeeDocument.findFirst({ where: { id, companyId, employeeId, isPublished: true, archivedAt: null }, include: { file: true } });
    if (!doc) throw notFound();
    await this.audit.log({ actorId, companyId, action: 'document.download.self', resourceType: 'EmployeeDocument', resourceId: id });
    return { url: await this.storage.signedUrl(doc.file.storageKey, doc.file.originalName, 60), expiresInSeconds: 60 };
  }

  private view<T extends object>(d: T) {
    const { fileId: _f, ...rest } = d as T & { fileId?: string };
    void _f;
    return rest;
  }
}
