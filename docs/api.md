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

# Phase 5 : organisation, personnel, contrats, documents, utilisateurs
## Endpoints entreprise (tout est filtré par l'entreprise du contexte serveur ; autre entreprise => 404)
- Organisation : GET|POST /establishments, /departments, /positions · PATCH /…/:id (désactivation refusée tant que des employés y sont affectés ; hiérarchie des départements sans cycle).
- Employés : GET|POST /employees · GET|PATCH /employees/:id · POST /employees/:id/status · GET /employees/:id/history · GET|POST /employees/:id/assignments · POST /employees/:id/invite · POST /employees/:id/deactivate-access. Matricule généré (M-0001) ou imposé, unique par entreprise. Données personnelles sensibles réservées à `employees.read` ; la paie et la comptabilité ont une lecture limitée ; un manager seul ne voit que son équipe directe.
- Statuts employé : ACTIVE → SUSPENDED|NOTICE|EXITED ; SUSPENDED → ACTIVE|NOTICE|EXITED ; NOTICE → ACTIVE|EXITED ; EXITED terminal. La sortie exige une date, clôture les contrats actifs et suspend l'accès.
- Contrats : GET /contracts (filtres statut, type, `expiringInDays`) · GET /contracts/:id · GET|POST /employees/:id/contracts · PATCH /contracts/:id · POST /contracts/:id/activate|renew|terminate. Un seul contrat actif à la fois ; renouvellement = nouveau contrat chaîné (`previousContractId`), l'ancien est clôturé. Un contrat dont la date de fin est passée n'est jamais « effectivement actif » (`effectiveStatus`). Rémunération contractuelle : écriture `compensation.manage`, lecture `compensation.read`.
- Documents : POST /employees/:id/documents (multipart `file` + category, title, isSensitive, isPublished, expiresAt, contractId) · GET /documents · GET /employees/:id/documents · GET /documents/:id/download-url · PATCH /documents/:id · POST /documents/:id/archive. Fichiers : PDF/PNG/JPEG, 10 Mo, contrôle de la signature binaire ET de l'extension, clé de stockage `companyId/catégorie/uuid`, URL signée de 60 s (local : jeton HMAC ; S3/R2 : URL présignée), téléchargements sensibles audités, archivage sans suppression. Pas d'antivirus intégré (à ajouter en production).
- Utilisateurs : GET /users · POST /users/invite · PUT /users/:membershipId/roles · POST /users/:membershipId/deactivate|reactivate|revoke-sessions · GET /roles · GET /permissions · PUT /roles/:id/permissions. Garde-fous : dernier administrateur protégé, séparation des tâches (payroll.approve incompatible avec calculate, submit et payments.create dans un même rôle).
- Entreprise : GET|PATCH /company/settings · PATCH /company/profile · GET /audit (filtres acteur, action, ressource, dates).
- Notifications : GET /notifications · POST /notifications/:id/read. Alertes de contrats générées par `POST /platform/subscriptions/sweep` (idempotentes via clé de déduplication).

## Phase 7 : workflow, paiements, bulletins, espace employé

- `POST /payroll/periods/:id/{submit,approve,reject,close,cancel}` : workflow d'approbation (rejet motivé ≥ 5 car., auto-approbation interdite sauf exception motivée).
- `POST /payments` (en-tête `Idempotency-Key` obligatoire), `POST /payments/:id/reverse`, `GET /payments`, `GET /payroll/periods/:id/dues`, preuve : `POST /payments/:id/proof`, `GET /payments/:id/proof-url`.
- `POST /payroll/payrolls/:id/payslips` (génération versionnée), `POST /payslips/:id/publish`, `GET /payslips`, `GET /payslips/:id/download-url` (audité).
- `GET /me`, `/me/home`, `/me/payslips`, `/me/payments`, `/me/documents`, `/me/correction-requests` (champs : phone, email, address, emergencyContact) ; traitement RH : `/correction-requests/:id/{approve,reject}`.
- `GET /reports/dashboard`, `/reports/payroll-mass`, `/reports/employees.csv`, `/reports/payroll/:periodId.csv` (exports audités, anti-injection de formules).

Limites : bulletin PDF de démonstration (filigrane si règles fictives), mention légale à compléter par l'entreprise.
