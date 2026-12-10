import { Injectable } from '@nestjs/common';
import type { Server } from 'socket.io';

// ========== Diffusion temps réel : le serveur dit « recompte » et chaque client relit ses propres compteurs ==========
@Injectable()
export class RealtimeService {
  server?: Server;

  toUsers(userIds: string[]) {
    if (!this.server) return;
    for (const id of new Set(userIds)) this.server.to(`user:${id}`).emit('badges');
  }

  toCompany(companyId: string) {
    this.server?.to(`company:${companyId}`).emit('badges');
  }
}
