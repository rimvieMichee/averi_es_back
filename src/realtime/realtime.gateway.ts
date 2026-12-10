import type { OnGatewayConnection, OnGatewayInit } from '@nestjs/websockets';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { TokenService } from '../auth/token.service.js';
import { RealtimeService } from './realtime.service.js';

// ========== Passerelle WebSocket : connexion acceptée seulement avec un ticket court délivré à un utilisateur connecté ==========
@WebSocketGateway({ path: '/api/v1/socket.io' })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() server!: Server;

  constructor(private readonly tokens: TokenService, private readonly realtime: RealtimeService) {}

  afterInit(server: Server) { this.realtime.server = server; }

  async handleConnection(client: Socket) {
    const ticket = (client.handshake.auth as { ticket?: unknown } | undefined)?.ticket;
    const payload = typeof ticket === 'string' ? await this.tokens.verifyTicket(ticket) : null;
    if (!payload) { client.disconnect(true); return; }
    await client.join(`user:${payload.sub}`);
    if (payload.cid) await client.join(`company:${payload.cid}`);
  }
}
