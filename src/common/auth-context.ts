import type { Request } from 'express';

// ========== Contexte d'authentification construit CÔTÉ SERVEUR à chaque requête ==========
export interface AuthContext {
  userId: string;
  email: string;
  isSuperAdmin: boolean;
  // ========== null pour le Super Admin ou tant qu'aucune entreprise n'est sélectionnée ==========
  companyId: string | null;
  membershipId: string | null;
  companyStatus: string | null;
  roles: string[];
  permissions: string[];
  mustChangePassword?: boolean;
  // ========== Établissement choisi pour l'affichage (en-tête x-establishment-id), vérifié côté serveur ==========
  establishmentId?: string | null;
}

export type AuthedRequest = Request & { auth?: AuthContext; requestId?: string };
