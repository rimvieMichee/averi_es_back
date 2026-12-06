# Averi — plateforme SaaS RH & paie

- `averiback/` : API NestJS (`/api/v1`), Prisma, PostgreSQL
- `averiweb/` : Angular + Angular Material (shells platform, company, employee)
- `docs/` : architecture, décisions (ADR)

Prérequis : Node 24 (`nvm use`), Docker.
Démarrage : `docker compose up -d`, puis `cd averiback && cp .env.example .env && npm run start:dev`, et `cd averiweb && npm start`.

Source de référence : Cahier_des_charges_RH_Manager_Claude_Code_avec_maquettes.pdf
Les règles de paie fournies sont des **règles de démonstration fictives** (voir docs/payroll-engine.md à venir).

## État d'avancement (phases 0 à 9)
Authentification, multi-entreprise, plateforme SaaS, organisation, employés, contrats, documents, rémunération, moteur de paie versionné (règles de DÉMONSTRATION fictives), workflow d'approbation, paiements idempotents, bulletins PDF, espace employé, rapports, tâches périodiques, Docker et CI. Voir `docs/` (architecture, sécurité, API, déploiement et limites connues).
