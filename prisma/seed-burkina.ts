import 'dotenv/config';
import * as argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PERMISSIONS, SYSTEM_ROLES } from '../src/common/permissions.js';

// ========== Jeu de données FICTIF d'une entreprise burkinabè (démonstration) ==========
// Usage local  : npm run db:seed:burkina
// Usage Supabase : npm run db:seed:burkina:remote   (utilise REMOTE_DATABASE_URL)
// Idempotent : ne fait rien si le compte existe déjà. Toutes les personnes, numéros et identifiants sont inventés.
const EMAIL = process.env.DEMO_COMPANY_EMAIL ?? 'helloentreprise@gmail.com';
const PASSWORD = process.env.DEMO_COMPANY_PASSWORD ?? 'entreprise2026';

const target = process.env.SEED_TARGET === 'remote' ? process.env.REMOTE_DATABASE_URL! : process.env.DATABASE_URL!;
const url = new URL(target);
url.searchParams.delete('sslmode');
const ssl = process.env.SEED_TARGET === 'remote' ? { rejectUnauthorized: false } : undefined;
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString(), ...(ssl ? { ssl } : {}) }) });

// ========== Règles de paie DE DÉMONSTRATION FICTIVES : aucun taux légal réel ==========
const DEMO_RULES = {
  warning: 'REGLES FICTIVES - NE PAS UTILISER EN PRODUCTION',
  rounding: { method: 'HALF_UP', scale: 0 },
  prorata: { method: 'CALENDAR_DAYS' },
  rules: [
    { code: 'DEMO_COTIS_SAL', label: 'Cotisation salariale (FICTIVE)', type: 'EMPLOYEE_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.05', ceiling: '500000' },
    { code: 'DEMO_IMPOT', label: 'Impôt (FICTIF)', type: 'EMPLOYEE_DEDUCTION', base: 'NET_TAXABLE', method: 'BRACKETS', brackets: [{ upTo: '100000', rate: '0' }, { upTo: null, rate: '0.1' }] },
    { code: 'DEMO_COTIS_PAT', label: 'Cotisation patronale (FICTIVE)', type: 'EMPLOYER_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.1', ceiling: '500000' },
  ],
};

// ========== Organisation : deux sites (Ouagadougou, Bobo-Dioulasso) et sept services ==========
const ESTABLISHMENTS = [
  { code: 'OUAGA', name: 'Siège - Ouagadougou', address: 'Avenue Kwame N\'Krumah, Ouagadougou' },
  { code: 'BOBO', name: 'Agence - Bobo-Dioulasso', address: 'Secteur 22, Accart-Ville, Bobo-Dioulasso' },
];
const DEPARTMENTS = [
  ['DG', 'Direction générale'], ['RH', 'Ressources humaines'], ['FIN', 'Finance et comptabilité'], ['COM', 'Commercial'],
  ['MKT', 'Marketing et communication'], ['LOG', 'Logistique et transport'], ['SI', 'Systèmes d\'information'], ['SG', 'Services généraux'],
];

// ========== 20 employés : [matricule, prénom, nom, sexe, naissance, embauche, site, service, fonction, catégorie, salaire, contrat, fin de contrat, transport, logement, quartier] ==========
type Emp = [string, string, string, 'M' | 'F', string, string, string, string, string, string, number, string, string | null, number, number, string];
const EMPLOYEES: Emp[] = [
  ['M-0001', 'Ibrahim', 'Ouédraogo', 'M', '1974-03-12', '2015-02-02', 'OUAGA', 'DG', 'Directeur général', 'Cadre supérieur', 1200000, 'CDI', null, 50000, 250000, 'Ouaga 2000'],
  ['M-0002', 'Aminata', 'Sawadogo', 'F', '1988-07-21', '2017-09-04', 'OUAGA', 'DG', 'Assistante de direction', 'Agent de maîtrise', 350000, 'CDI', null, 30000, 0, 'Tanghin'],
  ['M-0003', 'Fatoumata', 'Kaboré', 'F', '1983-11-05', '2016-01-11', 'OUAGA', 'RH', 'Responsable des ressources humaines', 'Cadre', 650000, 'CDI', null, 40000, 120000, 'Patte d\'Oie'],
  ['M-0004', 'Boureima', 'Zongo', 'M', '1992-04-30', '2020-03-02', 'OUAGA', 'RH', 'Chargé de recrutement et paie', 'Agent de maîtrise', 380000, 'CDI', null, 30000, 0, 'Gounghin'],
  ['M-0005', 'Salif', 'Compaoré', 'M', '1979-09-17', '2015-06-01', 'OUAGA', 'FIN', 'Directeur administratif et financier', 'Cadre supérieur', 900000, 'CDI', null, 50000, 200000, 'Zone du Bois'],
  ['M-0006', 'Mariam', 'Traoré', 'F', '1990-01-26', '2018-10-01', 'OUAGA', 'FIN', 'Comptable', 'Cadre', 420000, 'CDI', null, 30000, 60000, 'Dassasgho'],
  ['M-0007', 'Adama', 'Ilboudo', 'M', '1995-08-14', '2021-05-03', 'OUAGA', 'FIN', 'Caissier', 'Employé', 250000, 'CDI', null, 25000, 0, 'Nonsin'],
  ['M-0008', 'Moussa', 'Sankara', 'M', '1981-02-09', '2016-04-04', 'OUAGA', 'COM', 'Directeur commercial', 'Cadre supérieur', 800000, 'CDI', null, 50000, 180000, 'Ouaga 2000'],
  ['M-0009', 'Awa', 'Nikiéma', 'F', '1993-06-03', '2019-02-04', 'OUAGA', 'COM', 'Commerciale grands comptes', 'Agent de maîtrise', 300000, 'CDI', null, 30000, 0, 'Pissy'],
  ['M-0010', 'Issouf', 'Bationo', 'M', '1996-12-22', '2022-01-10', 'OUAGA', 'COM', 'Commercial terrain', 'Employé', 280000, 'CDI', null, 30000, 0, 'Somgandé'],
  ['M-0011', 'Rasmata', 'Tapsoba', 'F', '1998-05-18', '2025-07-01', 'BOBO', 'COM', 'Commerciale', 'Employé', 270000, 'CDD', '2026-12-31', 25000, 0, 'Sarfalao'],
  ['M-0012', 'Odile', 'Kaboré', 'F', '1997-10-08', '2026-03-02', 'OUAGA', 'MKT', 'Chargée de communication', 'Agent de maîtrise', 320000, 'CDD', '2027-02-28', 30000, 0, 'Tampouy'],
  ['M-0013', 'Souleymane', 'Ouattara', 'M', '1985-03-27', '2017-01-09', 'BOBO', 'LOG', 'Responsable logistique', 'Cadre', 500000, 'CDI', null, 40000, 100000, 'Accart-Ville'],
  ['M-0014', 'Boukary', 'Sanou', 'M', '1991-09-02', '2019-08-05', 'BOBO', 'LOG', 'Magasinier', 'Employé', 200000, 'CDI', null, 25000, 0, 'Secteur 15'],
  ['M-0015', 'Dramane', 'Konaté', 'M', '1989-07-11', '2023-02-06', 'BOBO', 'LOG', 'Chauffeur-livreur', 'Ouvrier', 180000, 'CDD', '2026-12-31', 20000, 0, 'Kuinima'],
  ['M-0016', 'Lassané', 'Kafando', 'M', '1987-01-15', '2018-11-05', 'OUAGA', 'LOG', 'Chauffeur-livreur', 'Ouvrier', 175000, 'CDI', null, 20000, 0, 'Bogodogo'],
  ['M-0017', 'Hamidou', 'Zoungrana', 'M', '1994-11-29', '2021-09-06', 'OUAGA', 'SI', 'Développeur', 'Cadre', 550000, 'CDI', null, 35000, 80000, 'Cissin'],
  ['M-0018', 'Yacouba', 'Sorgho', 'M', '1997-02-19', '2022-06-01', 'OUAGA', 'SI', 'Technicien support informatique', 'Agent de maîtrise', 320000, 'CDI', null, 30000, 0, 'Kossodo'],
  ['M-0019', 'Salamata', 'Yaméogo', 'F', '1986-04-04', '2016-03-07', 'OUAGA', 'SG', 'Agent d\'entretien', 'Ouvrier', 100000, 'CDI', null, 15000, 0, 'Wemtenga'],
  ['M-0020', 'Aïcha', 'Diallo', 'F', '2002-08-23', '2026-10-01', 'OUAGA', 'FIN', 'Stagiaire comptabilité', 'Stagiaire', 75000, 'STAGE', '2027-03-31', 0, 0, 'Karpala'],
];

async function main() {
  if (await prisma.user.findUnique({ where: { email: EMAIL } })) { console.log('Compte déjà présent : rien à faire.'); return; }

  // ========== Socle commun : permissions, forfait et règles de paie fictives (créés seulement s'ils manquent) ==========
  for (const code of Object.values(PERMISSIONS)) await prisma.permission.upsert({ where: { code }, update: {}, create: { code } });
  const plan = await prisma.plan.upsert({
    where: { code: 'STARTER-M' }, update: {},
    create: { code: 'STARTER-M', name: 'Starter mensuel', billingPeriod: 'MONTHLY', price: '50000', limits: { maxEstablishments: 5 } },
  });
  await prisma.plan.upsert({
    where: { code: 'STARTER-Y' }, update: {},
    create: { code: 'STARTER-Y', name: 'Starter annuel', billingPeriod: 'YEARLY', price: '540000', limits: { maxEstablishments: 5 } },
  });
  const rule = await prisma.payrollRuleVersion.upsert({
    where: { code_version: { code: 'DEMO-FICTIF', version: 1 } }, update: {},
    create: { code: 'DEMO-FICTIF', version: 1, country: 'BF', effectiveFrom: new Date('2026-01-01'), isDemo: true, parameters: DEMO_RULES },
  });

  // ========== Entreprise fictive ==========
  const company = await prisma.company.create({
    data: {
      name: 'Faso Services Intégrés', legalName: 'Faso Services Intégrés SARL (fictive)', sector: 'Distribution et services',
      ifu: 'FICT-00123456B', cnssNumber: 'FICT-CNSS-7788', address: 'Avenue Kwame N\'Krumah, Ouagadougou, Burkina Faso',
      contactEmail: EMAIL, contactPhone: '+226 25 30 00 00',
      // ========== Compte de démonstration à utilisateur unique : l'exception de séparation des tâches est activée (tracée) ==========
      settings: { create: { payDayOfMonth: 28, contractAlertDays: 45, defaultRuleSetCode: rule.code, allowSelfApprovalException: true } },
    },
  });
  const roles: Record<string, string> = {};
  const permissions = await prisma.permission.findMany();
  for (const [code, def] of Object.entries(SYSTEM_ROLES)) {
    const r = await prisma.role.create({
      data: {
        companyId: company.id, code, name: def.name, isSystem: true,
        permissions: { create: permissions.filter((p) => def.permissions.includes(p.code as never)).map((p) => ({ permissionId: p.id })) },
      },
    });
    roles[code] = r.id;
  }
  await prisma.subscription.create({
    data: { companyId: company.id, planId: plan.id, billingPeriod: 'MONTHLY', status: 'ACTIVE', startsAt: new Date('2026-12-01'), endsAt: new Date('2027-01-01'), priceSnapshot: '50000' },
  });

  // ========== Compte de connexion : porte tous les rôles pour pouvoir parcourir toute l'application ==========
  const user = await prisma.user.create({
    data: { email: EMAIL, firstName: 'Ibrahim', lastName: 'Ouédraogo', passwordHash: await argon2.hash(PASSWORD, { type: argon2.argon2id }), status: 'ACTIVE' },
  });
  const membership = await prisma.companyMembership.create({ data: { companyId: company.id, userId: user.id, status: 'ACTIVE' } });
  for (const roleId of Object.values(roles)) await prisma.membershipRole.create({ data: { companyId: company.id, membershipId: membership.id, roleId } });

  // ========== Organisation ==========
  const est: Record<string, string> = {};
  for (const e of ESTABLISHMENTS) est[e.code] = (await prisma.establishment.create({ data: { companyId: company.id, ...e } })).id;
  const dep: Record<string, string> = {};
  for (const [code, name] of DEPARTMENTS) dep[code] = (await prisma.department.create({ data: { companyId: company.id, code, name } })).id;
  const pos: Record<string, string> = {};
  for (const t of new Map(EMPLOYEES.map((e) => [e[8], e[9]])))
    pos[t[0]] = (await prisma.position.create({ data: { companyId: company.id, title: t[0], category: t[1], level: t[1] } })).id;

  // ========== Éléments de salaire ==========
  const comp = async (code: string, label: string) => (await prisma.salaryComponent.create({ data: { companyId: company.id, code, label, type: 'EARNING' } })).id;
  const cBase = await comp('BASE', 'Salaire de base');
  const cTransport = await comp('PRIME_TRANSPORT', 'Indemnité de transport');
  const cLogement = await comp('PRIME_LOGEMENT', 'Indemnité de logement');
  await prisma.salaryComponent.create({ data: { companyId: company.id, code: 'PRIME_RENDEMENT', label: 'Prime de rendement', type: 'EARNING', nature: 'VARIABLE' } });

  // ========== Employés, affectations, salaires, contrats, indemnités ==========
  const today = new Date('2026-12-06');
  for (const [no, first, last, sex, birth, hire, site, svc, job, , salary, ctype, cend, transport, logement, quarter] of EMPLOYEES) {
    const slug = `${first}.${last}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z.]/g, '');
    const n = Number(no.slice(2));
    const e = await prisma.employee.create({
      data: {
        companyId: company.id, employeeNumber: no, firstName: first, lastName: last, gender: sex, birthDate: new Date(birth), hireDate: new Date(hire),
        email: `${slug}@faso-services.example`, phone: `+226 ${['70', '75', '76', '60', '65'][n % 5]} ${String(10 + n).padStart(2, '0')} ${String(20 + n * 3).padStart(2, '0')} ${String(30 + n * 2).padStart(2, '0')}`,
        address: `${quarter}, ${site === 'BOBO' ? 'Bobo-Dioulasso' : 'Ouagadougou'}`,
        cnssNumber: `FICT-${String(4000000 + n * 1371)}`, paymentAccountMasked: `**** ${String(1000 + n * 37).slice(-4)}`,
        emergencyContact: { nom: `${['Salimata', 'Pascal', 'Hortense', 'Jean', 'Pauline'][n % 5]} ${last}`, lien: sex === 'M' ? 'Épouse' : 'Époux', telephone: `+226 70 ${String(40 + n).padStart(2, '0')} 00 ${String(10 + n).padStart(2, '0')}` },
      },
    });
    await prisma.employeeAssignment.create({ data: { companyId: company.id, employeeId: e.id, establishmentId: est[site], departmentId: dep[svc], positionId: pos[job], effectiveFrom: new Date(hire) } });
    await prisma.salaryHistory.create({ data: { companyId: company.id, employeeId: e.id, baseSalary: String(salary), effectiveFrom: new Date(hire), reason: 'Embauche' } });
    await prisma.employmentContract.create({
      data: {
        companyId: company.id, employeeId: e.id, contractType: ctype, startDate: new Date(hire), endDate: cend ? new Date(cend) : null, jobTitle: job,
        trialEndDate: new Date(new Date(hire).getTime() + 90 * 86400000), contractualSalary: String(salary),
        status: cend && new Date(cend) < today ? 'EXPIRED' : 'ACTIVE',
      },
    });
    const from = new Date(hire);
    if (transport) await prisma.employeeSalaryComponent.create({ data: { companyId: company.id, employeeId: e.id, componentId: cTransport, amount: String(transport), effectiveFrom: from } });
    if (logement) await prisma.employeeSalaryComponent.create({ data: { companyId: company.id, employeeId: e.id, componentId: cLogement, amount: String(logement), effectiveFrom: from } });
  }
  void cBase;
  console.log(`Entreprise fictive créée : ${EMPLOYEES.length} employés, compte ${EMAIL}.`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); }).finally(() => prisma.$disconnect());
