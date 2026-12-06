# Architecture Averi

Référence : cahier des charges v1.0 (§4, §5, §11). Produit : Averi, SaaS RH et paie multi-entreprises (marché initial : Burkina Faso).

## 1. Diagramme de contexte

```mermaid
flowchart LR
  SA[Super Admin] --> WEB
  CO[Profils entreprise: admin, RH, paie, directeur, comptable, manager] --> WEB
  EM[Employé] --> WEB
  WEB[averiweb Angular: shells platform / company / employee] -->|HTTPS /api/v1| API
  API[averiback NestJS monolithe modulaire] --> PG[(PostgreSQL)]
  API --> RD[(Redis + BullMQ)]
  API --> S3[(Stockage S3/R2 privé)]
  API --> MAIL[E-mail transactionnel]
  RD --> WK[Worker: PDF, notifications, exports]
  WK --> PG
  WK --> S3
```

## 2. Modules backend et frontières

Un seul déploiement NestJS. Chaque module n'expose que son service public ; aucun module n'importe le repository Prisma d'un autre.

| Module | Rôle | Dépend de |
|---|---|---|
| common, config, database | Guards, filtres, pipes, PrismaService, config validée | aucun |
| audit | Journal d'audit append-only | database |
| auth, users, roles | Login, tokens, memberships, RBAC, AuthContext | audit |
| platform | Entreprises, forfaits, abonnements, factures | auth, audit |
| organization | Établissements, départements, postes | auth |
| employees, contracts, documents | Dossiers, contrats, fichiers privés | organization, storage |
| compensation | Composants salariaux, historique de salaire | employees |
| payroll-engine | Calcul PUR (sans Nest, sans Prisma) | aucun |
| payroll | Périodes, workflow, snapshots, approbations | compensation, payroll-engine, audit |
| payments | Paiements, allocations, idempotence | payroll |
| payslips | PDF figés, publication | payroll, storage |
| notifications, reports | Jobs et lectures agrégées | tous en lecture |
| storage | Abstraction S3/R2, URL signées | aucun |

Règle : dépendances dirigées vers le bas du tableau ; pas de cycle. Hors MVP (congés, présence, prêts, recrutement) : modules vides non exposés, signalés « indisponible » côté UI.

## 3. Frontend

Un workspace Angular, trois shells en routes lazy : `/platform`, `/company`, `/employee`. Chacun a ses guards (rôle + permission), son layout et ses routes. Composants partagés dans `shared/` (DataTable, badges de statut, dialogues de confirmation, états chargement/vide/erreur). Les permissions affichées dans l'UI sont un confort ; la décision vraie est toujours côté serveur.

## 4. Conventions

- **API** : préfixe `/api/v1`, DTO validés (class-validator, whitelist, forbidNonWhitelisted), PATCH pour modifications partielles, POST pour commandes métier (`/payroll/periods/:id/approve`).
- **Erreurs** (format unique) : `{ "statusCode", "code", "message", "details?", "requestId", "timestamp" }`. Un objet d'un autre tenant répond 404, jamais 403.
- **Pagination** : `?page=1&pageSize=20&sort=champ:asc` ; réponse `{ items, total, page, pageSize, filters }`. pageSize max 100.
- **Dates** : UTC en base et API (ISO 8601) ; affichage Africa/Ouagadougou côté front.
- **Montants** : `Decimal` Prisma, transportés en chaîne dans le JSON, devise XOF (affichée FCFA). Jamais de `number` pour l'argent.
- **Identifiants** : UUID. Nommage : tables et colonnes Prisma en camelCase côté modèle, `@@map` snake_case en base.
- **Logs** : JSON structuré, `requestId`, jamais de mot de passe, token ou numéro bancaire complet.
- **Idempotence** : en-tête `Idempotency-Key` obligatoire sur POST /payments et commandes rejouables.
- **Commentaires dans le code** : format `// ========== texte ==========`.

## 5. Plan de tests par couche

Vitest (unitaires et intégration), Supertest (HTTP), base PostgreSQL dédiée aux tests d'intégration, Playwright (E2E). Tests d'accès croisé entre deux entreprises obligatoires dès la phase 3.
