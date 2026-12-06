# Modèle de données Averi (phase 2)

Source : `prisma/schema.prisma` + `prisma/migrations/*_init/migration.sql` (contraintes SQL).

## Principes appliqués
- UUID partout, `Decimal(18,2)` pour tous les montants, `Decimal(12,6)` pour les taux. Aucun Float.
- Chaque entité d'entreprise porte `companyId`. Unicité par entreprise : `(companyId, employeeNumber)`, `(companyId, code)`, `(companyId, year, month)`, `(companyId, idempotencyKey)`.
- **FK composées `(companyId, id)`** entre entités d'entreprise : un lien vers une ressource d'une autre entreprise est refusé par PostgreSQL, indépendamment du code applicatif.
- Historiques datés (`effectiveFrom/effectiveTo`) pour salaires, affectations, composants employé. Pas d'écrasement.
- Pas de suppression physique des données financières (triggers sur payments, payslips, audit_logs).

## Entités MVP
SaaS : Company, CompanySettings, Plan, Subscription, SubscriptionInvoice, SubscriptionPayment.
Identité : User, RefreshToken (familles de rotation), PasswordResetToken, Invitation, CompanyMembership, Role, Permission, RolePermission, MembershipRole.
Organisation : Establishment, Department (hiérarchie), Position.
Personnel : Employee, EmployeeAssignment, EmployeeHistory, EmploymentContract, EmployeeDocument, StoredFile.
Rémunération : SalaryHistory, SalaryComponent, EmployeeSalaryComponent.
Paie : PayrollRuleVersion, PayrollPeriod, Payroll, PayrollItem, PayrollApproval, PayrollAdjustment, Payslip.
Paiement : Payment, PaymentAllocation.
Transverse : Notification, AuditLog.

Hors MVP (V2/V3) : congés, présence, avances, prêts, recrutement. Non modélisés volontairement.

## Contraintes SQL ajoutées à la migration (non exprimables en Prisma)
- CHECK : montants positifs, `paidAmount <= netAmount`, mois 1-12, dates cohérentes.
- EXCLUDE (btree_gist) : pas de chevauchement de salaires ni d'affectations pour un employé.
- Index uniques partiels : un seul abonnement ACTIVE/GRACE par entreprise ; un seul bulletin courant par paie.
- Triggers : `audit_logs` append-only ; pas de DELETE sur `payments` et `payslips` ; snapshot de bulletin immuable ; lignes `payroll_items` verrouillées dès que la paie est APPROVED, PARTIALLY_PAID, PAID ou ADJUSTED.

## Décisions
- `StoredFile.companyId` est optionnel (fichiers plateforme, ex. logo) ; la FK composée ne s'applique qu'aux fichiers d'entreprise.
- `Payroll.paidAmount` est dénormalisé et recalculé depuis les allocations confirmées dans la même transaction ; le CHECK empêche tout dépassement du net.
- Les rôles sont des lignes par entreprise (rôles système copiés à la création) ; le catalogue de permissions est global.
- Rôles et jeux de règles : seed de démonstration FICTIF uniquement (`DEMO-FICTIF`, `isDemo=true`).
- Limites connues : `Department.managerEmployeeId`, `Payment.proofFileId`, `*.createdById` ne sont pas des FK (acteurs potentiellement hors entreprise, à durcir si besoin) ; RLS PostgreSQL en phase 9.

## Commandes
`npm run db:migrate` · `npm run db:seed` (comptes `*.test`, mot de passe de démonstration dans `prisma/seed.ts`) · `npm run test:int` (base dédiée `averi_test`).
