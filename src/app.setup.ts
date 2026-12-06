import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import type { AuthedRequest } from './common/auth-context.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';

// ========== Configuration commune à main.ts et aux tests e2e ==========
export function configureApp(app: INestApplication, opts: { swagger?: boolean; webOrigin?: string } = {}) {
  app.setGlobalPrefix('api/v1');
  // ========== Derrière le proxy Render : IP réelle (limitation de débit, audit) et protocole HTTPS ==========
  app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.use(helmet());
  app.use(cookieParser());
  // ========== Identifiant de requête propagé dans les erreurs et logs ==========
  app.use((req: Request, res: Response, next: NextFunction) => {
    const id = randomUUID();
    (req as AuthedRequest).requestId = id;
    res.setHeader('X-Request-Id', id);
    next();
  });
  if (opts.webOrigin) app.enableCors({ origin: opts.webOrigin, credentials: true, allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  if (opts.swagger) {
    const builder = new DocumentBuilder()
      .setTitle('Averi API')
      .setDescription(
        'API de la plateforme RH et paie Averi (multi-entreprise).\n\n' +
          '**Authentification** : POST /auth/login pose des cookies httpOnly (averi_at, averi_rt, averi_csrf). ' +
          'Les requêtes qui modifient des données doivent envoyer l\'en-tête `X-CSRF-Token` (valeur du cookie averi_csrf). ' +
          'Les paiements exigent aussi `Idempotency-Key`.\n\n' +
          '**Règles de paie** : les jeux « démonstration » sont FICTIFS et non utilisables en production.',
      )
      .setVersion('1.0')
      .addCookieAuth('averi_at', { type: 'apiKey', in: 'cookie', name: 'averi_at' })
      .addGlobalParameters({ name: 'X-CSRF-Token', in: 'header', required: false, description: 'Valeur du cookie averi_csrf (requêtes POST/PUT/PATCH/DELETE)' })
      .build();
    const doc = SwaggerModule.createDocument(app, builder);
    // ========== Regroupement par ressource : premier segment du chemin ==========
    for (const [path, item] of Object.entries(doc.paths)) {
      const tag = path.replace(/^\/api\/v1\//, '').split('/')[0] || 'racine';
      for (const op of Object.values(item as Record<string, { tags?: string[] }>)) if (op && typeof op === 'object') op.tags = [tag];
    }
    SwaggerModule.setup('api/docs', app, doc, { swaggerOptions: { persistAuthorization: true, tagsSorter: 'alpha' } });
  }
}
