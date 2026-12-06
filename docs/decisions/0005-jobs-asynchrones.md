# ADR 0005 — Jobs asynchrones (2026-12-06)
- Redis + BullMQ pour : génération PDF, notifications, exports, alertes d'expiration (cron).
- Chaque job porte une clé d'idempotence ; un rejeu ne crée ni doublon de notification ni second bulletin.
- Le worker est un processus séparé du même code (même image Docker, commande différente).
- Le calcul de paie lui-même reste synchrone et transactionnel pour le MVP ; passage en job possible si les volumes l'exigent.
