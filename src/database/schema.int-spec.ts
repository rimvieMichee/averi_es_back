import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

// ========== Tests d'intégrité du schéma : isolation tenant, contraintes, immutabilité ==========
const url = new URL(process.env.DATABASE_URL!);
url.pathname = '/averi_test';
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
const tag = Date.now().toString(36);

async function company(name: string) {
  return prisma.company.create({ data: { name: `${name}-${tag}`, legalName: `${name} fictive` } });
}
async function employee(companyId: string, number: string) {
  return prisma.employee.create({
    data: { companyId, employeeNumber: number, firstName: 'Test', lastName: 'Fictif', hireDate: new Date('2026-01-01') },
  });
}

let seq = parseInt(tag, 36) % 5000;
let A: { id: string };
let B: { id: string };

beforeAll(async () => {
  A = await company('A');
  B = await company('B');
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('isolation multi-tenant', () => {
  it('matricule unique par entreprise mais réutilisable dans une autre', async () => {
    await employee(A.id, 'M-1');
    await expect(employee(A.id, 'M-1')).rejects.toThrow();
    await expect(employee(B.id, 'M-1')).resolves.toBeTruthy();
  });

  it('refuse une affectation reliant une entreprise à un employé d\'une autre', async () => {
    const empB = await employee(B.id, 'M-2');
    const est = await prisma.establishment.create({ data: { companyId: A.id, name: 'S', code: 'S1' } });
    const dep = await prisma.department.create({ data: { companyId: A.id, name: 'D', code: 'D1' } });
    const pos = await prisma.position.create({ data: { companyId: A.id, title: 'P1' } });
    await expect(
      prisma.employeeAssignment.create({
        data: { companyId: A.id, employeeId: empB.id, establishmentId: est.id, departmentId: dep.id, positionId: pos.id, effectiveFrom: new Date('2026-01-01') },
      }),
    ).rejects.toThrow();
  });

  it('refuse un département parent d\'une autre entreprise', async () => {
    const parentB = await prisma.department.create({ data: { companyId: B.id, name: 'PB', code: 'PB' } });
    await expect(
      prisma.department.create({ data: { companyId: A.id, name: 'X', code: 'X', parentId: parentB.id } }),
    ).rejects.toThrow();
  });
});

describe('historique de salaire', () => {
  it('refuse deux salaires qui se chevauchent, accepte une succession', async () => {
    const emp = await employee(A.id, 'S-1');
    await prisma.salaryHistory.create({
      data: { companyId: A.id, employeeId: emp.id, baseSalary: '100000', effectiveFrom: new Date('2026-01-01'), effectiveTo: new Date('2026-06-30') },
    });
    await expect(
      prisma.salaryHistory.create({ data: { companyId: A.id, employeeId: emp.id, baseSalary: '120000', effectiveFrom: new Date('2026-06-01') } }),
    ).rejects.toThrow();
    await expect(
      prisma.salaryHistory.create({ data: { companyId: A.id, employeeId: emp.id, baseSalary: '120000', effectiveFrom: new Date('2026-07-01') } }),
    ).resolves.toBeTruthy();
  });

  it('conserve la précision Decimal', async () => {
    const emp = await employee(A.id, 'S-2');
    const s = await prisma.salaryHistory.create({
      data: { companyId: A.id, employeeId: emp.id, baseSalary: '123456.78', effectiveFrom: new Date('2026-01-01') },
    });
    expect(s.baseSalary.toString()).toBe('123456.78');
  });
});

describe('paie et paiements', () => {
  async function payrollFixture(c: { id: string }, num: string) {
    const rule = await prisma.payrollRuleVersion.upsert({
      where: { code_version: { code: 'TEST-FICTIF', version: 1 } },
      update: {},
      create: { code: 'TEST-FICTIF', version: 1, effectiveFrom: new Date('2026-01-01'), parameters: {} },
    });
    const emp = await employee(c.id, num);
    // ========== Période unique par appel : année distincte ==========
    const period = await prisma.payrollPeriod.create({ data: { companyId: c.id, year: 3000 + seq++, month: 1, ruleVersionId: rule.id } });
    const payroll = await prisma.payroll.create({
      data: { companyId: c.id, periodId: period.id, employeeId: emp.id, netAmount: '100000', grossAmount: '120000' },
    });
    return { period, payroll, emp };
  }

  it('période unique par entreprise, année et mois', async () => {
    const rule = await prisma.payrollRuleVersion.findFirstOrThrow({ where: { code: 'TEST-FICTIF' } }).catch(() =>
      prisma.payrollRuleVersion.create({ data: { code: 'TEST-FICTIF', version: 1, effectiveFrom: new Date('2026-01-01'), parameters: {} } }),
    );
    await prisma.payrollPeriod.create({ data: { companyId: B.id, year: 2030, month: 1, ruleVersionId: rule.id } });
    await expect(prisma.payrollPeriod.create({ data: { companyId: B.id, year: 2030, month: 1, ruleVersionId: rule.id } })).rejects.toThrow();
  });

  it('une paie par employé et période', async () => {
    const { period, emp } = await payrollFixture(A, 'P-1');
    await expect(prisma.payroll.create({ data: { companyId: A.id, periodId: period.id, employeeId: emp.id } })).rejects.toThrow();
  });

  it('refuse un paiement nul/négatif et un payé supérieur au net', async () => {
    await expect(prisma.payment.create({ data: { companyId: A.id, amount: '0', method: 'CASH', paidAt: new Date(), idempotencyKey: `k0-${tag}`, recordedById: A.id } })).rejects.toThrow();
    const { payroll } = await payrollFixture(A, 'P-2');
    await expect(prisma.payroll.update({ where: { id: payroll.id }, data: { paidAmount: '100000.01' } })).rejects.toThrow();
  });

  it('clé d\'idempotence unique par entreprise', async () => {
    const data = { amount: '1000', method: 'CASH' as const, paidAt: new Date(), idempotencyKey: `idem-${tag}`, recordedById: A.id };
    await prisma.payment.create({ data: { companyId: A.id, ...data } });
    await expect(prisma.payment.create({ data: { companyId: A.id, ...data } })).rejects.toThrow();
    await expect(prisma.payment.create({ data: { companyId: B.id, ...data } })).resolves.toBeTruthy();
  });

  it('refuse une allocation vers la paie d\'une autre entreprise', async () => {
    const { payroll } = await payrollFixture(B, 'P-3');
    const pay = await prisma.payment.create({ data: { companyId: A.id, amount: '10', method: 'CASH', paidAt: new Date(), idempotencyKey: `x-${tag}`, recordedById: A.id } });
    await expect(prisma.paymentAllocation.create({ data: { companyId: A.id, paymentId: pay.id, payrollId: payroll.id, amount: '10' } })).rejects.toThrow();
  });

  it('verrouille les lignes d\'une paie approuvée', async () => {
    const { payroll } = await payrollFixture(A, 'P-4');
    const item = { companyId: A.id, payrollId: payroll.id, componentCode: 'BASE', labelSnapshot: 'Base', type: 'EARNING' as const, baseAmount: '1', amount: '1' };
    await expect(prisma.payrollItem.create({ data: item })).resolves.toBeTruthy();
    await prisma.payroll.update({ where: { id: payroll.id }, data: { status: 'APPROVED' } });
    await expect(prisma.payrollItem.create({ data: item })).rejects.toThrow();
    await expect(prisma.payrollItem.deleteMany({ where: { payrollId: payroll.id } })).rejects.toThrow();
  });

  it('snapshot de bulletin immuable', async () => {
    const { payroll } = await payrollFixture(A, 'P-5');
    const file = await prisma.storedFile.create({ data: { companyId: A.id, storageKey: `k-${tag}-5`, originalName: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 1, sha256: 'x' } });
    const slip = await prisma.payslip.create({ data: { companyId: A.id, payrollId: payroll.id, number: `BUL-${tag}`, fileId: file.id, snapshot: { net: '100000' } } });
    await expect(prisma.payslip.update({ where: { id: slip.id }, data: { snapshot: { net: '999' } } })).rejects.toThrow();
    await expect(prisma.payslip.update({ where: { id: slip.id }, data: { publishedAt: new Date() } })).resolves.toBeTruthy();
    await expect(prisma.payslip.delete({ where: { id: slip.id } })).rejects.toThrow();
  });
});

describe('audit et abonnements', () => {
  it('journal d\'audit append-only', async () => {
    const log = await prisma.auditLog.create({ data: { companyId: A.id, action: 'test', resourceType: 'x' } });
    await expect(prisma.auditLog.update({ where: { id: log.id }, data: { action: 'hack' } })).rejects.toThrow();
    await expect(prisma.auditLog.delete({ where: { id: log.id } })).rejects.toThrow();
  });

  it('un seul abonnement actif par entreprise', async () => {
    const plan = await prisma.plan.create({ data: { code: `P-${tag}`, name: 'T', billingPeriod: 'MONTHLY', price: '1' } });
    const base = { companyId: B.id, planId: plan.id, billingPeriod: 'MONTHLY' as const, startsAt: new Date('2026-01-01'), endsAt: new Date('2026-02-01'), priceSnapshot: '1', status: 'ACTIVE' as const };
    await prisma.subscription.create({ data: base });
    await expect(prisma.subscription.create({ data: base })).rejects.toThrow();
  });
});
