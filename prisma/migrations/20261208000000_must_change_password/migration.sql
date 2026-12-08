-- ========== Mot de passe provisoire : changement imposé à la première connexion ==========
ALTER TABLE "users" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
