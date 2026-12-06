import { Controller, Get } from '@nestjs/common';
import { Public } from './common/decorators/index.js';

@Controller('health')
export class AppController {
  // ========== Sonde de santé publique : aucune donnée métier ==========
  @Public()
  @Get()
  health() {
    return { status: 'ok' };
  }
}
