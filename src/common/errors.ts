import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

// ========== Erreurs métier standard ==========
export const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Ressource introuvable' });
export const conflict = (code: string, message: string) => new ConflictException({ code, message });

// ========== Traduit une violation d'unicité Prisma en 409 explicite ==========
export function uniqueToConflict(e: unknown, code: string, message: string): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict(code, message);
  throw e;
}
