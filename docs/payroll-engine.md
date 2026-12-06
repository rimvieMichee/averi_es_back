# Moteur de paie Averi

> **AVERTISSEMENT** : aucune règle fiscale ou sociale du Burkina Faso (CNSS, IUTS, abattements, exonérations) n'est codée. Le moteur est configurable ; les jeux de règles livrés (seed, tests) sont **FICTIFS** et marqués `isDemo`. Les taux, plafonds, assiettes et formules légales doivent être fournis et validés par un professionnel de la paie (voir cahier des charges, annexe B).

## Principes
- `src/payroll-engine` : fonction pure `calculatePayroll(input)`, sans NestJS ni Prisma, `decimal.js`, déterministe (mêmes entrées => mêmes sorties, testé).
- Les règles sont des données (`PayrollRuleVersion.parameters`) : code, pays, version, date d'effet/fin, paramètres. Une période **épingle** la version applicable à sa date à sa création ; une version plus récente ne modifie jamais une période existante.
- Une version de règles est immuable ; une correction = nouvelle version. `isDemo=true` à la création ; seule `POST /platform/payroll-rules/:id/validate` (nom du valideur obligatoire) la lève.
- Chaque paie conserve un snapshot des entrées (`Payroll.inputSnapshot`), les lignes (`PayrollItem`) avec base, taux, explication, et la version de règles. Recalculer une période passée avec la configuration actuelle est impossible : le calcul n'utilise que la version épinglée et les données datées.

## Format des paramètres (`RuleParameters`)
```json
{ "rounding": {"method": "HALF_UP|HALF_EVEN|DOWN|UP", "scale": 0},
  "prorata": {"method": "CALENDAR_DAYS|NONE"},
  "rules": [{ "code": "...", "label": "...", "type": "EMPLOYEE_CONTRIBUTION|EMPLOYER_CONTRIBUTION|EMPLOYEE_DEDUCTION",
              "base": "GROSS|TAXABLE_GROSS|BASE_SALARY|NET_TAXABLE", "method": "RATE|BRACKETS|FIXED",
              "rate": "0.05", "ceiling": "500000", "exemptBelow": "...", "amount": "...", "brackets": [{"upTo": "100000", "rate": "0"}, {"upTo": null, "rate": "0.1"}] }] }
```
Les règles s'appliquent dans l'ordre ; `NET_TAXABLE` = brut imposable moins les cotisations salariales déjà calculées. Barème = progressif par tranches marginales. Validation structurelle stricte (`validateRuleParameters`).

## Calcul
1. Jours employés dans le mois (embauche/sortie) et facteur de prorata calendaire.
2. Salaire de base : moyenne pondérée par les jours si le salaire change en cours de mois (historique daté).
3. Éléments fixes (segments datés) et variables (saisis par période) : gains (dans le brut ou non), retenues, cotisations, informations.
4. Règles versionnées (assiette, plafond, exonération, taux/barème/fixe), arrondi par ligne selon la méthode du jeu.
5. `brut` = gains inclus dans le brut ; `net = brut + gains hors brut - retenues et cotisations salariales` ; `coût employeur = brut + cotisations patronales`.

## Anomalies
Bloquantes (empêchent la soumission, phase 7) : `NO_CONTRACT` (contrat absent, brouillon ou échu sur la période : un contrat expiré n'est jamais présumé actif), `NO_SALARY`, `NEGATIVE_NET`. Avertissements : `PARTIAL_CONTRACT_COVERAGE`, `EMPLOYEE_SUSPENDED`, `DEMO_RULES`.

## Calcul persistant (`PayrollService.calculate`)
Verrou optimiste (`revision`) sur la période, passage CALCULATING, calcul de toute la population, écriture en une transaction (paies, lignes, snapshot), puis NEEDS_REVIEW. Échec : retour à l'état précédent, rien de partiel. Employés sortis de la population : paie CANCELLED (jamais supprimée). Un recalcul incrémente `calculationVersion`.

## Tests
`src/payroll-engine/engine.spec.ts` (27 cas : calcul, plafond, barème, prorata entrée/sortie, changement de salaire, anomalies, arrondis, exonération, propriété net = brut - retenues) et `test/payroll.e2e-spec.ts`. Ces cas prouvent la **mécanique** sur des règles fictives ; les cas de référence légaux (annexe 14.3) restent à fournir par un expert local.
