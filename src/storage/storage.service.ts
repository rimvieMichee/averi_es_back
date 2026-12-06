import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { v2 as cloudinary } from 'cloudinary';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppEnv } from '../config/env.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const SIGNATURES: { mime: string; ext: string[]; magic: number[] }[] = [
  { mime: 'application/pdf', ext: ['pdf'], magic: [0x25, 0x50, 0x44, 0x46] },
  { mime: 'image/png', ext: ['png'], magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', ext: ['jpg', 'jpeg'], magic: [0xff, 0xd8, 0xff] },
];

// ========== Stockage privé : disque local (dev/test) ou S3/R2 (production). Jamais de lien public permanent ==========
@Injectable()
export class StorageService {
  private readonly logger = new Logger('Storage');
  private s3?: S3Client;
  private cloudinaryReady = false;

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  private get driver() { return this.config.get('STORAGE_DRIVER', { infer: true }); }
  private get bucket() { return this.config.get('S3_BUCKET', { infer: true }); }
  private get root() { return resolve(this.config.get('STORAGE_LOCAL_DIR', { infer: true })); }

  // ========== Contrôle du contenu RÉEL (signature binaire), de l'extension et de la taille ==========
  validate(file: { originalname: string; size: number; buffer: Buffer }): { mime: string; safeName: string } {
    if (file.size > MAX_FILE_BYTES || file.buffer.length > MAX_FILE_BYTES) throw new BadRequestException({ code: 'FILE_TOO_LARGE', message: 'Fichier trop volumineux (10 Mo maximum)' });
    if (file.buffer.length === 0) throw new BadRequestException({ code: 'FILE_EMPTY', message: 'Fichier vide' });
    const ext = file.originalname.split('.').pop()?.toLowerCase() ?? '';
    const sig = SIGNATURES.find((s) => s.magic.every((b, i) => file.buffer[i] === b));
    if (!sig || !sig.ext.includes(ext)) {
      throw new BadRequestException({ code: 'FILE_TYPE_REJECTED', message: 'Type de fichier non autorisé (PDF, PNG ou JPEG uniquement, extension cohérente)' });
    }
    const safeName = file.originalname.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
    return { mime: sig.mime, safeName };
  }

  // ========== Cloudinary : tout est déposé en « authenticated » (jamais d'URL publique), en ressource brute (PDF, images) ==========
  private cld() {
    if (!this.cloudinaryReady) {
      cloudinary.config({
        cloud_name: this.config.get('CLOUDINARY_CLOUD_NAME', { infer: true }),
        api_key: this.config.get('CLOUDINARY_API_KEY', { infer: true }),
        api_secret: this.config.get('CLOUDINARY_API_SECRET', { infer: true }),
        secure: true,
      });
      this.cloudinaryReady = true;
    }
    return cloudinary;
  }
  private publicId(key: string) { return `${this.config.get('CLOUDINARY_FOLDER', { infer: true })}/${key}`; }

  async put(key: string, body: Buffer, mime: string): Promise<void> {
    if (this.driver === 'cloudinary') {
      await new Promise<void>((ok, ko) => {
        this.cld().uploader.upload_stream(
          { public_id: this.publicId(key), resource_type: 'raw', type: 'authenticated', overwrite: false, context: `mime=${mime}` },
          (err) => (err ? ko(err) : ok()),
        ).end(body);
      });
      return;
    }
    if (this.driver === 's3') {
      await this.client().send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: mime, ServerSideEncryption: undefined }));
      return;
    }
    const path = this.localPath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }

  async read(key: string): Promise<Buffer> {
    if (this.driver === 'cloudinary') {
      // ========== Lecture côté serveur via URL signée : le navigateur ne voit jamais l'URL Cloudinary ==========
      const url = this.cld().url(this.publicId(key), { resource_type: 'raw', type: 'authenticated', sign_url: true, secure: true });
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Cloudinary a répondu ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    }
    if (this.driver === 's3') {
      const out = await this.client().send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await out.Body!.transformToByteArray());
    }
    return readFile(this.localPath(key));
  }

  // ========== URL signée de courte durée, émise UNIQUEMENT après contrôle d'accès par l'appelant ==========
  async signedUrl(key: string, filename: string, ttlSeconds = 60): Promise<string> {
    if (this.driver === 's3') {
      return getSignedUrl(this.client(), new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: `attachment; filename="${filename}"` }), { expiresIn: ttlSeconds });
    }
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = Buffer.from(JSON.stringify({ k: key, n: filename, e: exp })).toString('base64url');
    return `${this.config.get('PUBLIC_API_URL', { infer: true })}/api/v1/files/download?t=${payload}.${this.sign(payload)}`;
  }

  // ========== Vérification du jeton du driver local (HMAC + expiration) ==========
  verifyLocalToken(token: string): { key: string; name: string } | null {
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = this.sign(payload);
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { k: string; n: string; e: number };
    if (data.e < Date.now() / 1000) return null;
    return { key: data.k, name: data.n };
  }

  private sign(payload: string) {
    return createHmac('sha256', this.config.get('JWT_ACCESS_SECRET', { infer: true })).update(`file:${payload}`).digest('base64url');
  }

  private localPath(key: string) {
    const full = resolve(join(this.root, key));
    // ========== Protection contre la traversée de répertoire ==========
    if (!full.startsWith(this.root)) throw new BadRequestException({ code: 'BAD_KEY', message: 'Clé invalide' });
    return full;
  }

  private client() {
    this.s3 ??= new S3Client({
      region: 'auto', endpoint: this.config.get('S3_ENDPOINT', { infer: true }), forcePathStyle: true,
      credentials: { accessKeyId: this.config.get('S3_ACCESS_KEY', { infer: true }), secretAccessKey: this.config.get('S3_SECRET_KEY', { infer: true }) },
    });
    return this.s3;
  }
}
