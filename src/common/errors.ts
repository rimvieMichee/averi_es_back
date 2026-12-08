import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

// ========== Erreurs métier standard ==========
export const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Ressource introuvable' });
// ========== Compte avec accès employé mais sans fiche reliée : dire quoi faire plutôt que « introuvable » ==========
export const notLinked = () => new NotFoundException({
  code: 'EMPLOYEE_NOT_LINKED',
  message: 'Votre compte n\'est relié à aucune fiche employé. Demandez au service RH d\'ouvrir votre fiche (avec la même adresse e-mail) puis de cliquer sur « Créer l\'accès employé ».',
});
export const conflict = (code: string, message: string) => new ConflictException({ code, message });

// ========== Traduit une violation d'unicité Prisma en 409 explicite ==========
export function uniqueToConflict(e: unknown, code: string, message: string): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict(code, message);
  throw e;
}
