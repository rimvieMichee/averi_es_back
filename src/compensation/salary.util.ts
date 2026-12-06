import { Prisma } from '../generated/prisma/client.js';
import { conflict } from '../common/errors.js';
import { addDaysUTC } from '../common/dates.js';

// ========== Nouvelle rémunération historisée : clôture l'ancienne la veille de la date d'effet, jamais d'écrasement ==========
export async function setSalaryTx(
  tx: Prisma.TransactionClient,
  p: { companyId: string; employeeId: string; baseSalary: string; effectiveFrom: Date; actorId: string; reason?: string },
) {
  const current = await tx.salaryHistory.findFirst({ where: { companyId: p.companyId, employeeId: p.employeeId, effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
  if (current) {
    if (p.effectiveFrom <= current.effectiveFrom) {
      throw conflict('SALARY_EFFECTIVE_DATE', 'La date d\'effet doit être postérieure à la rémunération en cours');
    }
    await tx.salaryHistory.update({ where: { id: current.id }, data: { effectiveTo: addDaysUTC(p.effectiveFrom, -1) } });
  }
  return tx.salaryHistory.create({
    data: { companyId: p.companyId, employeeId: p.employeeId, baseSalary: new Prisma.Decimal(p.baseSalary), effectiveFrom: p.effectiveFrom, createdById: p.actorId, reason: p.reason },
  });
}
