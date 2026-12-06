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
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Averi API').setVersion('1.0').build());
    SwaggerModule.setup('api/docs', app, doc);
  }
}
