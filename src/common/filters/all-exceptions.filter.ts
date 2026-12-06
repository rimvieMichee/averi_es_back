import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthedRequest } from '../auth-context.js';

// ========== Format d'erreur unique : statusCode, code, message, details, requestId, timestamp ==========
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<AuthedRequest>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'Erreur interne du serveur';
    let details: unknown;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else {
        const b = body as Record<string, unknown>;
        code = (b.code as string) ?? defaultCode(status);
        message = Array.isArray(b.message) ? 'Données invalides' : ((b.message as string) ?? message);
        if (Array.isArray(b.message)) details = b.message;
        else if (b.details) details = b.details;
      }
      if (code === 'INTERNAL_ERROR') code = defaultCode(status);
    } else {
      // ========== Erreur inattendue : détail dans les logs, jamais dans la réponse ==========
      this.logger.error(`[${req.requestId}] ${(exception as Error)?.message}`, (exception as Error)?.stack);
    }

    res.status(status).json({
      statusCode: status,
      code,
      message,
      ...(details ? { details } : {}),
      requestId: req.requestId,
      timestamp: new Date().toISOString(),
    });
  }
}

function defaultCode(status: number): string {
  const map: Record<number, string> = {
    400: 'BAD_REQUEST', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
    409: 'CONFLICT', 423: 'LOCKED', 429: 'TOO_MANY_REQUESTS',
  };
  return map[status] ?? 'ERROR';
}
