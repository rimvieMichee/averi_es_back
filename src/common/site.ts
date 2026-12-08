import type { Prisma } from '../generated/prisma/client.js';
import type { AuthContext } from './auth-context.js';

// ========== Filtre d'affichage par établissement (affectation en cours). Ne s'applique qu'aux lectures. ==========
export const siteEmployee = (ctx: AuthContext): Prisma.EmployeeWhereInput =>
  ctx.establishmentId ? { assignments: { some: { establishmentId: ctx.establishmentId, effectiveTo: null } } } : {};
