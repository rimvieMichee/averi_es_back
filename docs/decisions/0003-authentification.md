# ADR 0003 — Authentification et sessions (2026-12-06)
- Mots de passe : Argon2id.
- Access token JWT court (15 min), refresh token opaque rotatif (7 jours), stocké haché en base, révocable, détection de réutilisation (révoque la famille).
- Transport : cookies HttpOnly + Secure + SameSite=Strict pour le refresh ; access token en cookie HttpOnly également, protection CSRF par en-tête double-submit. Pas de token en localStorage.
- Limitation de tentatives (throttler), verrouillage progressif, récupération de mot de passe par jeton à usage unique.
- MFA (TOTP) prévu pour Super Admin et rôles sensibles, activable après le MVP.
- Super Admin : compte plateforme séparé, sans membership d'entreprise.
- Choix de l'entreprise active : sélection validée côté serveur, jeton de contexte signé.
