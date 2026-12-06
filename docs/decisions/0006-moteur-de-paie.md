# ADR 0006 — Moteur de paie (2026-12-06)
- Fonction pure : `calculate(input, ruleSet) -> résultat détaillé`, sans accès base ni HTTP, déterministe et reproductible.
- Arithmétique `decimal.js` ; arrondi défini par règle (méthode et précision), jamais implicite.
- Règles versionnées : code, pays, version, date d'effet, date de fin, paramètres (assiette, taux, plafond, seuil, exonération, arrondi).
- Chaque période épingle une version de règles ; le snapshot (entrées, bases, taux, versions) est stocké dans Payroll/PayrollItem. On ne recalcule jamais le passé avec la configuration actuelle.
- **Règles de démonstration FICTIVES** : jeu `DEMO-FICTIF` marqué `isDemo=true`, refus d'approbation en production tant qu'un jeu validé par un expert n'est pas activé. Aucun taux CNSS/IUTS réel n'est codé.
- Machine à états explicite (période, paie, paiement) avec transitions testées ; commandes métier, pas de changement de statut générique.
- Séparation des tâches : l'approbateur doit différer du préparateur ; exception d'entreprise explicite, tracée.
