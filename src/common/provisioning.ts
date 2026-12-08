import type { Prisma } from '../generated/prisma/client.js';
import { conflict } from './errors.js';

// ========== Crée un compte avec mot de passe provisoire (à changer à la première connexion) et l'appartenance ==========
// Refuse toute adresse déjà connue : une entreprise ne doit jamais pouvoir remplacer le mot de passe d'un compte existant.
export async function createTemporaryAccount(
  tx: Prisma.TransactionClient,
  input: { companyId: string; email: string; firstName: string; lastName: string; passwordHash: string; roleCodes: string[] },
) {
  const email = input.email.trim().toLowerCase();
  if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
    throw conflict('EMAIL_IN_USE', 'Un compte existe déjà avec cette adresse : envoyez plutôt une invitation (sans mot de passe)');
  }
  const roles = await tx.role.findMany({ where: { companyId: input.companyId, code: { in: input.roleCodes } }, select: { id: true } });
  const user = await tx.user.create({
    data: { email, firstName: input.firstName, lastName: input.lastName, passwordHash: input.passwordHash, status: 'ACTIVE', mustChangePassword: true },
  });
  const membership = await tx.companyMembership.create({ data: { companyId: input.companyId, userId: user.id, status: 'ACTIVE' } });
  await tx.membershipRole.createMany({ data: roles.map((r) => ({ companyId: input.companyId, membershipId: membership.id, roleId: r.id })) });
  await tx.invitation.updateMany({ where: { companyId: input.companyId, email, acceptedAt: null }, data: { expiresAt: new Date() } });
  return user;
}
