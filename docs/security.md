# Sécurité Averi (état phase 3)

## Authentification
- Mots de passe : Argon2id ; politique : 12 caractères minimum et 3 classes parmi minuscule, majuscule, chiffre, symbole.
- Connexion : réponse identique pour compte inconnu et mauvais mot de passe ; temps égalisé par un hash factice ; verrouillage 15 min après 5 échecs ; limitation 10/min sur /auth/login.
- Session : access token JWT HS256 (15 min) + refresh token opaque (7 jours), stockés en cookies HttpOnly, SameSite=Strict, Secure en production. Seul le hash SHA-256 du refresh token est en base.
- Rotation : chaque /auth/refresh révoque le jeton présenté et en émet un nouveau dans la même famille. Un jeton déjà utilisé révoque toute la famille (rejeu détecté, audité).
- CSRF : double-submit. Cookie lisible `averi_csrf` + en-tête `X-CSRF-Token` obligatoires sur toute requête non GET/HEAD/OPTIONS authentifiée et sur /auth/refresh. Limite connue : protège contre un site tiers, pas contre un sous-domaine compromis.
- Mot de passe oublié : réponse 204 uniforme, jeton à usage unique valable 1 h, toutes les sessions révoquées après réinitialisation. L'envoi réel d'e-mails reste à brancher (phase 9) ; en développement le lien est journalisé.
- MFA : non implémenté (prévu après le MVP, voir ADR 0003).

## Autorisation et tenant
- Garde globale AuthGuard : authentifie, vérifie le CSRF, construit l'AuthContext depuis la base à CHAQUE requête (utilisateur actif, appartenance active, rôles, permissions). Révocation d'appartenance ou suspension d'utilisateur : effet immédiat.
- Garde globale PermissionsGuard : refus par défaut. Toute route doit déclarer @Public, @AuthenticatedOnly, @PlatformOnly ou @RequirePermissions.
- Le Super Admin n'a pas de contexte entreprise : les routes entreprise lui répondent 403 TENANT_REQUIRED.
- companyId vient uniquement de l'AuthContext ; un `companyId` envoyé par le client est rejeté (DTO whitelist) ; ressource d'un autre tenant : 404.
- Entreprise SUSPENDED : lecture seule (GET autorisés, écritures 403 COMPANY_SUSPENDED). ARCHIVED : accès refusé. Politique à confirmer avec le propriétaire du produit (cahier §10.3).
- Abonnement expiré : à brancher en phase 4.

## Journal d'audit
Connexions réussies/échouées/verrouillées, rejeu de refresh token, changement d'entreprise, mot de passe oublié/réinitialisé. Les clés de métadonnées sensibles (pass, secret, token, hash, iban, account, card) sont filtrées. Table append-only (trigger SQL).

## Variables d'environnement
`DATABASE_URL`, `JWT_ACCESS_SECRET` (32 caractères minimum, obligatoire), `NODE_ENV`, `PORT`, `WEB_ORIGIN`, `COOKIE_SECURE`, `ACCESS_TTL_SECONDS`, `REFRESH_TTL_DAYS`. Aucun secret dans Git (`.env` ignoré).

## Tests
`npm run test:e2e` : 24 scénarios (accès croisé, permissions, CSRF, rotation/rejeu, verrouillage, suspension, révocation, reset).

## Phase 7

- Paiements : clé d'idempotence unique par entreprise, verrous `FOR UPDATE` sur les paies, solde recalculé serveur depuis les allocations confirmées, annulation par contre-passation tracée.
- Bulletins : PDF généré uniquement depuis le snapshot figé ; URL signée 60 s, téléchargement audité ; l'employé n'accède qu'à ses bulletins publiés.
- Espace employé : l'employé est déduit du jeton, jamais d'un paramètre.
- Exports CSV : préfixe `'` pour les cellules commençant par `= + - @`.
