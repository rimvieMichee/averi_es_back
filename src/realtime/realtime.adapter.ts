import { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { ServerOptions } from 'socket.io';

// ========== Adaptateur Socket.IO : CORS limité à l'origine de l'interface ==========
export class AveriIoAdapter extends IoAdapter {
  constructor(app: INestApplicationContext, private readonly origin?: string) { super(app); }

  override createIOServer(port: number, options?: Partial<ServerOptions>) {
    return super.createIOServer(port, { ...options, cors: { origin: this.origin ?? false } } as ServerOptions);
  }
}
