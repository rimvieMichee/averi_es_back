import 'dotenv/config';
import argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PERMISSIONS, SYSTEM_ROLES } from '../src/common/permissions.js';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

// ========== Mot de passe de DÉMONSTRATION uniquement (données synthétiques) ==========
const DEMO_PASSWORD = 'Demo#Averi2026';

async function createCompany(name: string, ifu: string, planId: string) {
  const company = await prisma.company.create({
    data: { name, legalName: `${name} SARL (fictive)`, ifu, sector: 'Services', settings: { create: {} } },
  });
  const permissions = await prisma.permission.findMany();
  for (const [code, def] of Object.entries(SYSTEM_ROLES)) {
    await prisma.role.create({
      data: {
        companyId: company.id, code, name: def.name, isSystem: true,
        permissions: { create: permissions.filter((p) => def.permissions.includes(p.code as never)).map((p) => ({ permissionId: p.id })) },
      },
    });
  }
  await prisma.subscription.create({
    data: {
      companyId: company.id, planId, billingPeriod: 'MONTHLY', status: 'ACTIVE',
      startsAt: new Date('2026-12-01'), endsAt: new Date('2027-01-01'), priceSnapshot: '50000',
    },
  });
  return company;
}

async function createUser(email: string, firstName: string, lastName: string, hash: string, companyId?: string, roleCode?: string) {
  const user = await prisma.user.create({ data: { email, firstName, lastName, passwordHash: hash, status: 'ACTIVE' } });
  if (companyId && roleCode) {
    const role = await prisma.role.findUniqueOrThrow({ where: { companyId_code: { companyId, code: roleCode } } });
    const membership = await prisma.companyMembership.create({ data: { companyId, userId: user.id, status: 'ACTIVE' } });
    await prisma.membershipRole.create({ data: { companyId, membershipId: membership.id, roleId: role.id } });
  }
  return user;
}

async function main() {
  const existing = await prisma.user.count();
  if (existing > 0) {
    console.log('Base déjà peuplée : seed ignoré.');
    return;
  }
  const hash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });

  // ========== Catalogue global de permissions ==========
  await prisma.permission.createMany({ data: Object.values(PERMISSIONS).map((code) => ({ code })) });

  // ========== Super Administrateur de démonstration ==========
  await prisma.user.create({
    data: { email: 'superadmin@averi.test', firstName: 'Super', lastName: 'Admin', passwordHash: hash, isSuperAdmin: true, status: 'ACTIVE' },
  });

  // ========== Forfaits fixes ==========
  const monthly = await prisma.plan.create({ data: { code: 'STARTER-M', name: 'Starter mensuel', billingPeriod: 'MONTHLY', price: '50000', limits: { maxEstablishments: 2 } } });
  await prisma.plan.create({ data: { code: 'STARTER-Y', name: 'Starter annuel', billingPeriod: 'YEARLY', price: '540000', limits: { maxEstablishments: 2 } } });

  // ========== Règles de paie DE DÉMONSTRATION FICTIVES : aucun taux légal réel ==========
  await prisma.payrollRuleVersion.create({
    data: {
      code: 'DEMO-FICTIF', version: 1, country: 'BF', effectiveFrom: new Date('2026-01-01'), isDemo: true,
      parameters: {
        warning: 'REGLES FICTIVES - NE PAS UTILISER EN PRODUCTION',
        rounding: { method: 'HALF_UP', scale: 0 },
        prorata: { method: 'CALENDAR_DAYS' },
        rules: [
          { code: 'DEMO_COTIS_SAL', label: 'Cotisation salariale (FICTIVE)', type: 'EMPLOYEE_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.05', ceiling: '500000' },
          { code: 'DEMO_IMPOT', label: 'Impôt (FICTIF)', type: 'EMPLOYEE_DEDUCTION', base: 'NET_TAXABLE', method: 'BRACKETS', brackets: [{ upTo: '100000', rate: '0' }, { upTo: null, rate: '0.1' }] },
          { code: 'DEMO_COTIS_PAT', label: 'Cotisation patronale (FICTIVE)', type: 'EMPLOYER_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.1', ceiling: '500000' },
        ],
      },
    },
  });

  // ========== Deux entreprises fictives pour tester l'isolation ==========
  const a = await createCompany('Alpha Demo', 'IFU-DEMO-A', monthly.id);
  const b = await createCompany('Beta Demo', 'IFU-DEMO-B', monthly.id);
  for (const [c, slug] of [[a, 'alpha'], [b, 'beta']] as const) {
    await createUser(`admin@${slug}.test`, 'Admin', slug, hash, c.id, 'ADMIN');
    await createUser(`rh@${slug}.test`, 'Rita', 'RH', hash, c.id, 'HR');
    await createUser(`paie@${slug}.test`, 'Paul', 'Paie', hash, c.id, 'PAYROLL_MANAGER');
    await createUser(`directeur@${slug}.test`, 'Diane', 'Directrice', hash, c.id, 'DIRECTOR');
    await createUser(`compta@${slug}.test`, 'Cédric', 'Compta', hash, c.id, 'ACCOUNTANT');
    const est = await prisma.establishment.create({ data: { companyId: c.id, name: 'Siège', code: 'SIEGE' } });
    const dep = await prisma.department.create({ data: { companyId: c.id, name: 'Direction', code: 'DIR' } });
    const pos = await prisma.position.create({ data: { companyId: c.id, title: 'Agent', category: 'Employé', level: 'N1' } });
    await prisma.salaryComponent.createMany({
      data: [
        { companyId: c.id, code: 'BASE', label: 'Salaire de base', type: 'EARNING' },
        { companyId: c.id, code: 'PRIME', label: 'Prime (fictive)', type: 'EARNING', nature: 'VARIABLE' },
      ],
    });
    for (let i = 1; i <= 3; i++) {
      const emp = await prisma.employee.create({
        data: { companyId: c.id, employeeNumber: `M-${String(i).padStart(4, '0')}`, firstName: `Employé${i}`, lastName: `Fictif${slug}`, hireDate: new Date('2026-01-05') },
      });
      await prisma.employeeAssignment.create({
        data: { companyId: c.id, employeeId: emp.id, establishmentId: est.id, departmentId: dep.id, positionId: pos.id, effectiveFrom: new Date('2026-01-05') },
      });
      await prisma.salaryHistory.create({
        data: { companyId: c.id, employeeId: emp.id, baseSalary: String(150000 + i * 25000), effectiveFrom: new Date('2026-01-05') },
      });
      await prisma.employmentContract.create({
        data: { companyId: c.id, employeeId: emp.id, contractType: 'CDI', startDate: new Date('2026-01-05'), status: 'ACTIVE' },
      });
    }
  }
  console.log('Seed de démonstration terminé (données fictives).');
}

main().finally(() => prisma.$disconnect());
