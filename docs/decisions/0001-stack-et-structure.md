# ADR 0001 — Stack et structure (2026-12-06)
- Nom du produit : Averi. Dossiers : `averiback` (NestJS 12), `averiweb` (Angular 22 + Material).
- Node 24 LTS (Angular 22 exige Node >= 22.22). Prisma 7.10.1 stable (8.0 n'existe qu'en RC).
- Monolithe modulaire NestJS ; PostgreSQL schéma partagé avec companyId ; RLS étudiée en phase 9.
- Un seul workspace Angular, trois shells (platform, company, employee) en routes lazy.
- Règles de paie : moteur configurable, règles de DÉMONSTRATION fictives, jamais présentées comme légales.
- Tests : Vitest (livré par les générateurs Angular 22 et Nest 12), Supertest, Playwright en E2E.
