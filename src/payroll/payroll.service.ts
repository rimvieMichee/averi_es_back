import { siteEmployee } from '../common/site.js';
import { ConflictException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { conflict, notFound } from '../common/errors.js';
import { paged, PageQuery } from '../common/pagination/page.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { calculatePayroll, ENGINE_VERSION, validateRuleParameters } from '../payroll-engine/engine.js';
import type { ComponentInput, EngineInput, ItemType } from '../payroll-engine/types.js';

const EDITABLE = ['DRAFT', 'NEEDS_REVIEW', 'REJECTED'] as const;
const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

@Injectable()
export class PayrollService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ========== Création d'une période : unique par entreprise et mois ; épingle une version de règles datée ==========
  async createPeriod(ctx: AuthContext, dto: { year: number; month: number }) {
    const start = new Date(Date.UTC(dto.year, dto.month - 1, 1));
    const settings = await this.prisma.companySettings.findUnique({ where: { companyId: ctx.companyId! } });
    const candidates = await this.prisma.payrollRuleVersion.findMany({
      where: { effectiveFrom: { lte: start }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }], ...(settings?.defaultRuleSetCode ? { code: settings.defaultRuleSetCode } : {}) },
      orderBy: [{ isDemo: 'asc' }, { effectiveFrom: 'desc' }, { version: 'desc' }],
    });
    const rule = candidates[0];
    if (!rule) throw conflict('NO_RULES', 'Aucun jeu de règles de paie applicable à cette période : demandez à la plateforme d\'en activer un');
    try {
      const p = await this.prisma.payrollPeriod.create({ data: { companyId: ctx.companyId!, year: dto.year, month: dto.month, ruleVersionId: rule.id, preparedById: ctx.userId } });
      await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.period.create', resourceType: 'PayrollPeriod', resourceId: p.id, metadata: { year: dto.year, month: dto.month, rule: `${rule.code}@${rule.version}` } });
      return p;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('DUPLICATE_PERIOD', 'Une période existe déjà pour ce mois');
      throw e;
    }
  }

  async listPeriods(ctx: AuthContext, q: PageQuery & { year?: number; month?: number; status?: string }) {
    const where: Prisma.PayrollPeriodWhereInput = { companyId: ctx.companyId!, ...(q.year ? { year: q.year } : {}), ...(q.month ? { month: q.month } : {}), ...(q.status ? { status: q.status as never } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.payrollPeriod.findMany({ where, orderBy: [{ year: 'desc' }, { month: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { approvals: { orderBy: { createdAt: 'desc' }, take: 1 } } }),
      this.prisma.payrollPeriod.count({ where }),
    ]);
    const items = await Promise.all(rows.map(async (r) => ({ ...r, approvals: undefined, lastApproval: r.approvals[0] ?? null, totals: await this.totals(ctx.companyId!, r.id) })));
    return paged(items, total, q, { year: q.year, month: q.month, status: q.status });
  }

  async getPeriod(ctx: AuthContext, id: string) {
    const p = await this.prisma.payrollPeriod.findFirst({ where: { id, companyId: ctx.companyId! }, include: { ruleVersion: { select: { id: true, code: true, version: true, country: true, isDemo: true, effectiveFrom: true, validatedBy: true, validatedAt: true } }, approvals: { orderBy: { createdAt: 'asc' } } } });
    if (!p) throw notFound();
    return { ...p, totals: await this.totals(ctx.companyId!, id) };
  }

  // ========== Totaux de période : masse brute, retenues, net, coût employeur, effectif, anomalies, payé/restant ==========
  async totals(companyId: string, periodId: string) {
    const live = { companyId, periodId, status: { not: 'CANCELLED' as const } };
    const [agg, headcount, rows] = await Promise.all([
      this.prisma.payroll.aggregate({ where: live, _sum: { grossAmount: true, deductions: true, netAmount: true, employerCost: true, paidAmount: true } }),
      this.prisma.payroll.count({ where: live }),
      this.prisma.payroll.findMany({ where: live, select: { anomalies: true } }),
    ]);
    let blocking = 0, warnings = 0;
    for (const r of rows) for (const a of r.anomalies as unknown as { severity: string }[]) a.severity === 'BLOCKING' ? blocking++ : warnings++;
    const z = new Prisma.Decimal(0);
    const net = agg._sum.netAmount ?? z, paid = agg._sum.paidAmount ?? z;
    return { headcount, gross: agg._sum.grossAmount ?? z, deductions: agg._sum.deductions ?? z, net, employerCost: agg._sum.employerCost ?? z, paid, remaining: net.minus(paid), blockingAnomalies: blocking, warnings };
  }

  // ========== Population éligible : embauchés avant la fin du mois, non sortis avant son début ==========
  async population(ctx: AuthContext, periodId: string) {
    const p = await this.getPeriod(ctx, periodId);
    const { start, end } = this.bounds(p.year, p.month);
    return this.prisma.employee.findMany({
      where: { companyId: ctx.companyId!, hireDate: { lte: end }, OR: [{ exitDate: null }, { exitDate: { gte: start } }] },
      select: { id: true, employeeNumber: true, firstName: true, lastName: true, status: true, hireDate: true, exitDate: true }, orderBy: { lastName: 'asc' },
    });
  }

  async variables(ctx: AuthContext, periodId: string) {
    await this.getPeriod(ctx, periodId);
    return this.prisma.payrollVariable.findMany({ where: { companyId: ctx.companyId!, periodId }, include: { component: { select: { code: true, label: true, type: true } }, employee: { select: { employeeNumber: true, firstName: true, lastName: true } } } });
  }

  // ========== Remplace l'ensemble des variables de la période (primes, retenues exceptionnelles) ==========
  async setVariables(ctx: AuthContext, periodId: string, items: { employeeId: string; componentId: string; amount: string; note?: string }[]) {
    const p = await this.getPeriod(ctx, periodId);
    if (!EDITABLE.includes(p.status as never)) throw conflict('PERIOD_LOCKED', `Période ${p.status} : saisie impossible`);
    const key = new Set<string>();
    for (const i of items) {
      const k = `${i.employeeId}:${i.componentId}`;
      if (key.has(k)) throw conflict('DUPLICATE_VARIABLE', 'Un même élément ne peut être saisi qu\'une fois par employé');
      key.add(k);
    }
    const [emps, comps] = await Promise.all([
      this.prisma.employee.count({ where: { companyId: ctx.companyId!, id: { in: [...new Set(items.map((i) => i.employeeId))] } } }),
      this.prisma.salaryComponent.findMany({ where: { companyId: ctx.companyId!, id: { in: [...new Set(items.map((i) => i.componentId))] }, isActive: true } }),
    ]);
    if (emps !== new Set(items.map((i) => i.employeeId)).size || comps.length !== new Set(items.map((i) => i.componentId)).size) throw notFound();
    if (comps.some((c) => c.nature !== 'VARIABLE')) throw conflict('NOT_VARIABLE', 'Seuls les éléments variables se saisissent par période');
    await this.prisma.$transaction([
      this.prisma.payrollVariable.deleteMany({ where: { companyId: ctx.companyId!, periodId } }),
      this.prisma.payrollVariable.createMany({ data: items.map((i) => ({ companyId: ctx.companyId!, periodId, employeeId: i.employeeId, componentId: i.componentId, amount: new Prisma.Decimal(i.amount), note: i.note, createdById: ctx.userId })) }),
    ]);
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.variables.set', resourceType: 'PayrollPeriod', resourceId: periodId, metadata: { count: items.length } });
    return this.variables(ctx, periodId);
  }

  // ========== Calcul : verrou optimiste, moteur pur, tout est écrit dans UNE transaction ==========
  async calculate(ctx: AuthContext, periodId: string, employeeIds?: string[]) {
    const p = await this.getPeriod(ctx, periodId);
    if (!EDITABLE.includes(p.status as never)) throw conflict('PERIOD_LOCKED', `Période ${p.status} : calcul impossible`);
    const claimed = await this.prisma.payrollPeriod.updateMany({ where: { id: periodId, companyId: ctx.companyId!, status: p.status, revision: p.revision }, data: { status: 'CALCULATING', revision: { increment: 1 }, preparedById: ctx.userId } });
    if (claimed.count === 0) throw new ConflictException({ code: 'CONCURRENT_UPDATE', message: 'La période a été modifiée simultanément, réessayez' });
    try {
      const rule = await this.prisma.payrollRuleVersion.findUniqueOrThrow({ where: { id: p.ruleVersionId } });
      // ========== Règles invalides : erreur métier explicite (409), jamais une 500 ==========
      let rules: ReturnType<typeof validateRuleParameters>;
      try { rules = validateRuleParameters(rule.parameters); } catch (e) { throw new ConflictException({ code: 'INVALID_RULES', message: (e as Error).message }); }
      const population = (await this.population(ctx, periodId)).filter((e) => !employeeIds || employeeIds.includes(e.id));
      if (employeeIds && population.length !== new Set(employeeIds).size) throw notFound();
      const ids = population.map((e) => e.id);
      const [contracts, salaries, fixed, vars] = await Promise.all([
        this.prisma.employmentContract.findMany({ where: { companyId: ctx.companyId!, employeeId: { in: ids } } }),
        this.prisma.salaryHistory.findMany({ where: { companyId: ctx.companyId!, employeeId: { in: ids } }, orderBy: { effectiveFrom: 'asc' } }),
        this.prisma.employeeSalaryComponent.findMany({ where: { companyId: ctx.companyId!, employeeId: { in: ids } }, include: { component: true }, orderBy: { effectiveFrom: 'asc' } }),
        this.prisma.payrollVariable.findMany({ where: { companyId: ctx.companyId!, periodId, employeeId: { in: ids } }, include: { component: true } }),
      ]);
      const ruleSet = { code: rule.code, version: rule.version, isDemo: rule.isDemo };
      const results = population.map((e) => {
        const components: ComponentInput[] = [];
        const grouped = new Map<string, typeof fixed>();
        for (const f of fixed.filter((x) => x.employeeId === e.id && x.component.isActive)) grouped.set(f.componentId, [...(grouped.get(f.componentId) ?? []), f]);
        for (const rowsOf of grouped.values()) {
          const c = rowsOf[0].component;
          components.push({ code: c.code, label: c.label, type: c.type as ItemType, nature: 'FIXED', inGross: c.inGross, taxable: c.taxable, segments: rowsOf.map((r) => ({ from: r.effectiveFrom, to: r.effectiveTo, amount: r.amount.toString() })) });
        }
        for (const v of vars.filter((x) => x.employeeId === e.id)) components.push({ code: v.component.code, label: v.component.label, type: v.component.type as ItemType, nature: 'VARIABLE', inGross: v.component.inGross, taxable: v.component.taxable, amount: v.amount.toString() });
        const input: EngineInput = {
          period: { year: p.year, month: p.month }, employee: { id: e.id, hireDate: e.hireDate, exitDate: e.exitDate, status: e.status },
          contracts: contracts.filter((c) => c.employeeId === e.id).map((c) => ({ type: c.contractType, startDate: c.startDate, endDate: c.endDate, status: c.status })),
          salaries: salaries.filter((s) => s.employeeId === e.id).map((s) => ({ from: s.effectiveFrom, to: s.effectiveTo, amount: s.baseSalary.toString() })),
          components, rules, ruleSet,
        };
        return { employee: e, input, result: calculatePayroll(input) };
      });

      await this.prisma.$transaction(async (tx) => {
        const kept = new Set<string>();
        for (const { employee, input, result } of results) {
          if (result.excluded) continue;
          kept.add(employee.id);
          const existing = await tx.payroll.findUnique({ where: { companyId_periodId_employeeId: { companyId: ctx.companyId!, periodId, employeeId: employee.id } } });
          const data = {
            status: 'CALCULATED' as const, grossAmount: result.gross, deductions: result.deductions, netAmount: result.net, employerCost: result.employerCost,
            anomalies: result.anomalies as unknown as Prisma.InputJsonValue, calculatedAt: new Date(),
            inputSnapshot: { engine: ENGINE_VERSION, ruleVersionId: rule.id, input: JSON.parse(JSON.stringify(input)), calculation: result.calculation } as unknown as Prisma.InputJsonValue,
          };
          const payroll = existing
            ? await tx.payroll.update({ where: { id: existing.id }, data: { ...data, calculationVersion: { increment: 1 } } })
            : await tx.payroll.create({ data: { companyId: ctx.companyId!, periodId, employeeId: employee.id, ...data } });
          await tx.payrollItem.deleteMany({ where: { companyId: ctx.companyId!, payrollId: payroll.id } });
          await tx.payrollItem.createMany({
            data: result.items.map((i) => ({ companyId: ctx.companyId!, payrollId: payroll.id, componentCode: i.componentCode, labelSnapshot: i.label, type: i.type, baseAmount: i.baseAmount, rateSnapshot: i.rate, amount: i.amount, explanation: i.explanation as Prisma.InputJsonValue, sortOrder: i.sortOrder })),
          });
        }
        // ========== Employés sortis de la population (ou recalcul restreint) : paies annulées, jamais supprimées ==========
        if (!employeeIds) {
          await tx.payroll.updateMany({ where: { companyId: ctx.companyId!, periodId, employeeId: { notIn: [...kept] }, status: { not: 'CANCELLED' } }, data: { status: 'CANCELLED', grossAmount: 0, deductions: 0, netAmount: 0, employerCost: 0 } });
        }
        await tx.payrollPeriod.update({ where: { id: periodId }, data: { status: 'NEEDS_REVIEW' } });
      });
      await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'payroll.calculate', resourceType: 'PayrollPeriod', resourceId: periodId, metadata: { employees: results.filter((r) => !r.result.excluded).length, rule: `${rule.code}@${rule.version}` } });
      return this.getPeriod(ctx, periodId);
    } catch (e) {
      // ========== Échec : la période retrouve son état précédent, aucune paie partielle n'est conservée ==========
      await this.prisma.payrollPeriod.updateMany({ where: { id: periodId, status: 'CALCULATING' }, data: { status: p.status as never } });
      throw e;
    }
  }

  async results(ctx: AuthContext, periodId: string, q: PageQuery & { anomalies?: string }) {
    await this.getPeriod(ctx, periodId);
    const where: Prisma.PayrollWhereInput = {
      companyId: ctx.companyId!, periodId, status: { not: 'CANCELLED' },
      ...(ctx.establishmentId ? { AND: [{ employee: siteEmployee(ctx) }] } : {}),
      ...(q.search ? { employee: { OR: [{ lastName: { contains: q.search, mode: 'insensitive' } }, { firstName: { contains: q.search, mode: 'insensitive' } }, { employeeNumber: { contains: q.search } }] } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.payroll.findMany({ where, include: { employee: { select: { id: true, employeeNumber: true, firstName: true, lastName: true } } }, orderBy: { employee: { lastName: 'asc' } } }),
      this.prisma.payroll.count({ where }),
    ]);
    const mapped = rows.map((r) => {
      const an = r.anomalies as unknown as { severity: string }[];
      return { id: r.id, employee: r.employee, status: r.status, gross: r.grossAmount, deductions: r.deductions, net: r.netAmount, employerCost: r.employerCost, paid: r.paidAmount, blocking: an.filter((a) => a.severity === 'BLOCKING').length, warnings: an.filter((a) => a.severity === 'WARNING').length, calculationVersion: r.calculationVersion };
    });
    const filtered = q.anomalies === 'true' ? mapped.filter((r) => r.blocking > 0) : mapped;
    const items = filtered.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
    return { ...paged(items, q.anomalies === 'true' ? filtered.length : total, q, { search: q.search, anomalies: q.anomalies }), totals: await this.totals(ctx.companyId!, periodId) };
  }

  // ========== Détail d'une paie : entrées figées, composants, bases/taux, résultats et version de règles ==========
  async detail(ctx: AuthContext, periodId: string, payrollId: string) {
    const r = await this.prisma.payroll.findFirst({
      where: { id: payrollId, periodId, companyId: ctx.companyId! },
      include: { items: { orderBy: { sortOrder: 'asc' } }, employee: { select: { id: true, employeeNumber: true, firstName: true, lastName: true } }, period: { include: { ruleVersion: { select: { code: true, version: true, isDemo: true, effectiveFrom: true, validatedBy: true } } } } },
    });
    if (!r) throw notFound();
    const { period, ...rest } = r;
    return { ...rest, period: { id: period.id, year: period.year, month: period.month, status: period.status }, ruleVersion: period.ruleVersion, preview: !['APPROVED', 'PARTIALLY_PAID', 'PAID'].includes(r.status) };
  }

  bounds(year: number, month: number) {
    return { start: new Date(Date.UTC(year, month - 1, 1)), end: new Date(Date.UTC(year, month, 0)) };
  }

  // ========== Jeux de règles visibles par l'entreprise ==========
  rules() {
    return this.prisma.payrollRuleVersion.findMany({ select: { id: true, code: true, version: true, country: true, effectiveFrom: true, effectiveTo: true, isDemo: true, validatedBy: true, validatedAt: true }, orderBy: [{ code: 'asc' }, { version: 'desc' }] });
  }
}
