import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import type { AppEnv } from './config/env.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get<ConfigService<AppEnv, true>>(ConfigService);
  configureApp(app, { swagger: config.get('SWAGGER_ENABLED', { infer: true }), webOrigin: config.get('WEB_ORIGIN', { infer: true }) });
  await app.listen(config.get('PORT', { infer: true }));
}
await bootstrap();
