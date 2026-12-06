# API Averi (état phase 4)
Préfixe `/api/v1`. Swagger : `/api/docs` (hors production). Erreurs : `{statusCode, code, message, details?, requestId, timestamp}`. Listes : `{items, total, page, pageSize, filters}`.

## Auth (public sauf mention)
POST /auth/login · POST /auth/refresh (CSRF) · POST /auth/logout · GET /auth/me (connecté) · POST /auth/switch-company (connecté, CSRF) · POST /auth/forgot-password · POST /auth/reset-password · POST /auth/accept-invitation

## Plateforme (Super Admin uniquement)
- GET /platform/dashboard · GET /platform/audit
- POST|GET /platform/companies · GET|PATCH /platform/companies/:id · PATCH /platform/companies/:id/status (motif obligatoire sauf réactivation) · POST /platform/companies/:id/admin
- POST /platform/companies/:id/subscriptions (changement de forfait, effet à l'échéance sauf `startsAt`)
- GET|POST /platform/plans · PATCH /platform/plans/:id
- GET /platform/subscriptions · POST /platform/subscriptions/sweep
- GET /platform/invoices · POST /platform/invoices/:id/payments (en-tête `Idempotency-Key` obligatoire)

## Entreprise
GET /subscriptions/current · GET /employees · GET /employees/:id (lecture minimale, CRUD en phase 5)

## Règles métier de la phase 4
- Création d'entreprise = une transaction : entreprise, paramètres, 7 rôles système, abonnement PENDING, facture émise (numéro AV-AAAA-NNNNNN via séquence SQL), invitation de l'administrateur (valable 7 jours, jeton haché).
- Facture payée en totalité => abonnement ACTIVE (si la date de début est atteinte) ; l'ancien abonnement vivant passe EXPIRED. Règlements partiels possibles, plafonnés au solde, verrou de ligne contre les règlements simultanés, idempotence par `facture:clé`.
- Cycle : ACTIVE -> GRACE (échéance dépassée) -> EXPIRED (après `graceDays`, 15 par défaut). `POST /platform/subscriptions/sweep` exécute ce cycle ; la planification automatique (cron/BullMQ) est prévue en phase 9.
- Entreprise SUSPENDED ou sans abonnement vivant (au-delà de la grâce) : lecture seule. ARCHIVED : accès refusé. Aucune donnée n'est jamais supprimée.
- Transitions d'entreprise : DRAFT->ACTIVE|ARCHIVED, ACTIVE->SUSPENDED|ARCHIVED, SUSPENDED->ACTIVE|ARCHIVED, ARCHIVED->(aucune).
- Le prix d'un forfait modifié n'affecte pas les abonnements existants (`priceSnapshot`).
