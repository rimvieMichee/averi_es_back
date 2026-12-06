import { Decimal } from 'decimal.js';
import type { Anomaly, ComponentInput, EngineInput, EngineItem, EngineResult, ItemType, RuleDef, RuleParameters, SalarySegment } from './types.js';

export const ENGINE_VERSION = 'averi-engine/1';
const DAY = 86_400_000;

// ========== Validation structurelle des paramètres d'un jeu de règles (aucune valeur légale n'est présumée) ==========
export function validateRuleParameters(p: unknown): RuleParameters {
  const err = (m: string): never => { throw new Error(`Paramètres de règles invalides : ${m}`); };
  if (!p || typeof p !== 'object') return err('objet attendu');
  const o = p as Record<string, unknown>;
  const r = o.rounding as { method?: string; scale?: number } | undefined;
  if (!r || !['HALF_UP', 'HALF_EVEN', 'DOWN', 'UP'].includes(r.method ?? '') || !Number.isInteger(r.scale) || (r.scale as number) < 0 || (r.scale as number) > 4) err('rounding');
  const pr = o.prorata as { method?: string } | undefined;
  if (!pr || !['CALENDAR_DAYS', 'NONE'].includes(pr.method ?? '')) err('prorata');
  if (!Array.isArray(o.rules)) return err('rules');
  const codes = new Set<string>();
  for (const rule of o.rules as RuleDef[]) {
    if (!rule.code || codes.has(rule.code)) err(`code de règle manquant ou dupliqué (${rule.code})`);
    codes.add(rule.code);
    if (!['EMPLOYEE_CONTRIBUTION', 'EMPLOYER_CONTRIBUTION', 'EMPLOYEE_DEDUCTION'].includes(rule.type)) err(`type (${rule.code})`);
    if (!['GROSS', 'TAXABLE_GROSS', 'BASE_SALARY', 'NET_TAXABLE'].includes(rule.base)) err(`assiette (${rule.code})`);
    if (rule.method === 'RATE' && !isDec(rule.rate)) err(`taux (${rule.code})`);
    if (rule.method === 'FIXED' && !isDec(rule.amount)) err(`montant (${rule.code})`);
    if (rule.method === 'BRACKETS') {
      if (!Array.isArray(rule.brackets) || rule.brackets.length === 0) err(`tranches (${rule.code})`);
      let last = new Decimal(-1);
      rule.brackets!.forEach((b, i, arr) => {
        if (!isDec(b.rate)) err(`taux de tranche (${rule.code})`);
        if (b.upTo === null) { if (i !== arr.length - 1) err(`tranche ouverte non finale (${rule.code})`); return; }
        if (!isDec(b.upTo) || new Decimal(b.upTo).lte(last)) err(`bornes croissantes (${rule.code})`);
        last = new Decimal(b.upTo);
      });
    }
    if (!['RATE', 'BRACKETS', 'FIXED'].includes(rule.method)) err(`méthode (${rule.code})`);
  }
  return o as unknown as RuleParameters;
}
const isDec = (v: unknown) => typeof v === 'string' && /^\d+(\.\d+)?$/.test(v);

const MODES = { HALF_UP: Decimal.ROUND_HALF_UP, HALF_EVEN: Decimal.ROUND_HALF_EVEN, DOWN: Decimal.ROUND_DOWN, UP: Decimal.ROUND_UP } as const;
const round = (v: Decimal, rules: RuleParameters) => v.toDecimalPlaces(rules.rounding.scale, MODES[rules.rounding.method]);

const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY) + 1;
const maxD = (a: Date, b: Date) => (a > b ? a : b);
const minD = (a: Date, b: Date) => (a < b ? a : b);

// ========== Jours d'un segment daté à l'intérieur de la fenêtre [from, to] ==========
function overlapDays(seg: { from: Date; to: Date | null }, from: Date, to: Date): number {
  const s = maxD(seg.from, from);
  const e = seg.to ? minD(seg.to, to) : to;
  return e >= s ? daysBetween(s, e) : 0;
}

// ========== Calcul pur et reproductible d'une paie individuelle : mêmes entrées => mêmes sorties ==========
export function calculatePayroll(input: EngineInput): EngineResult {
  const { rules } = input;
  const start = utc(input.period.year, input.period.month - 1, 1);
  const end = utc(input.period.year, input.period.month, 0);
  const daysInPeriod = daysBetween(start, end);
  const from = maxD(start, input.employee.hireDate);
  const to = input.employee.exitDate ? minD(end, input.employee.exitDate) : end;
  const employedDays = to >= from ? daysBetween(from, to) : 0;
  const zero = new Decimal(0);
  const base: EngineResult = {
    excluded: employedDays === 0, gross: zero, deductions: zero, net: zero, employerCost: zero, items: [], anomalies: [],
    calculation: { engine: ENGINE_VERSION, employedDays, daysInPeriod, prorataFactor: '0', ruleSet: input.ruleSet },
  };
  if (employedDays === 0) return base;

  const anomalies: Anomaly[] = [];
  const prorate = rules.prorata.method === 'CALENDAR_DAYS';
  const factor = prorate ? new Decimal(employedDays).div(daysInPeriod) : new Decimal(1);
  base.calculation.prorataFactor = factor.toFixed(6);
  const items: EngineItem[] = [];
  let order = 0;
  const push = (it: Omit<EngineItem, 'sortOrder'>) => items.push({ ...it, sortOrder: order++ });

  // ========== Contrat applicable : un contrat expiré ou absent n'est jamais présumé actif ==========
  const usable = input.contracts.filter((c) => c.status !== 'DRAFT' && c.startDate <= to && (!c.endDate || c.endDate >= from));
  if (usable.length === 0) anomalies.push({ code: 'NO_CONTRACT', severity: 'BLOCKING', message: 'Aucun contrat applicable pendant la période' });
  else if (!usable.some((c) => c.startDate <= from && (!c.endDate || c.endDate >= to))) {
    anomalies.push({ code: 'PARTIAL_CONTRACT_COVERAGE', severity: 'WARNING', message: 'Le contrat ne couvre pas toute la période travaillée' });
  }
  if (input.employee.status === 'SUSPENDED') anomalies.push({ code: 'EMPLOYEE_SUSPENDED', severity: 'WARNING', message: 'Employé suspendu : vérifier le droit à rémunération' });
  if (input.ruleSet.isDemo) anomalies.push({ code: 'DEMO_RULES', severity: 'WARNING', message: 'Règles de DÉMONSTRATION fictives : résultat non légal' });

  // ========== Salaire de base : moyenne pondérée par les jours si le salaire change en cours de période ==========
  const salarySeg = input.salaries.filter((s) => overlapDays(s, from, to) > 0);
  let baseSalary = zero;
  let baseRef = zero;
  if (salarySeg.length === 0) {
    anomalies.push({ code: 'NO_SALARY', severity: 'BLOCKING', message: 'Aucun salaire de base en vigueur pendant la période' });
  } else if (prorate) {
    const parts = salarySeg.map((s) => ({ amount: s.amount, days: overlapDays(s, from, to) }));
    baseSalary = round(parts.reduce((a, p) => a.plus(new Decimal(p.amount).mul(p.days)), zero).div(daysInPeriod), rules);
    baseRef = new Decimal(salarySeg[salarySeg.length - 1].amount);
    push({ componentCode: 'BASE', label: 'Salaire de base', type: 'EARNING', baseAmount: baseRef, rate: null, amount: baseSalary, explanation: { method: 'prorata calendaire', segments: parts, employedDays, daysInPeriod } });
  } else {
    baseSalary = round(new Decimal(salarySeg[salarySeg.length - 1].amount), rules);
    baseRef = baseSalary;
    push({ componentCode: 'BASE', label: 'Salaire de base', type: 'EARNING', baseAmount: baseRef, rate: null, amount: baseSalary, explanation: { method: 'montant plein' } });
  }

  let gross = baseSalary;
  let taxableGross = baseSalary;
  let nonGrossEarnings = zero;
  let employeeContrib = zero;
  let deductions = zero;
  let employerContrib = zero;

  const amountOf = (c: ComponentInput): { amount: Decimal; explanation: Record<string, unknown> } => {
    if (c.nature === 'FIXED' && c.segments) {
      const segs = c.segments.filter((s) => overlapDays(s, from, to) > 0);
      if (!prorate) {
        const last = segs[segs.length - 1];
        return { amount: round(last ? new Decimal(last.amount) : zero, rules), explanation: { method: 'montant plein' } };
      }
      const parts = segs.map((s) => ({ amount: s.amount, days: overlapDays(s, from, to) }));
      return { amount: round(parts.reduce((a, p) => a.plus(new Decimal(p.amount).mul(p.days)), zero).div(daysInPeriod), rules), explanation: { method: 'prorata calendaire', segments: parts } };
    }
    return { amount: round(new Decimal(c.amount ?? '0'), rules), explanation: { method: 'montant saisi' } };
  };

  // ========== Éléments saisis : gains, retenues, cotisations manuelles, informations ==========
  for (const c of input.components) {
    const { amount, explanation } = amountOf(c);
    if (amount.isZero() && c.type !== 'INFORMATION') continue;
    push({ componentCode: c.code, label: c.label, type: c.type, baseAmount: amount, rate: null, amount, explanation: { ...explanation, nature: c.nature } });
    if (c.type === 'EARNING') {
      if (c.inGross) { gross = gross.plus(amount); if (c.taxable) taxableGross = taxableGross.plus(amount); }
      else nonGrossEarnings = nonGrossEarnings.plus(amount);
    } else if (c.type === 'EMPLOYEE_CONTRIBUTION') { employeeContrib = employeeContrib.plus(amount); deductions = deductions.plus(amount); }
    else if (c.type === 'EMPLOYEE_DEDUCTION') deductions = deductions.plus(amount);
    else if (c.type === 'EMPLOYER_CONTRIBUTION') employerContrib = employerContrib.plus(amount);
  }

  // ========== Règles versionnées : assiette, plafond, exonération, taux ou barème ==========
  for (const rule of rules.rules) {
    const raw = { GROSS: gross, TAXABLE_GROSS: taxableGross, BASE_SALARY: baseSalary, NET_TAXABLE: Decimal.max(taxableGross.minus(employeeContrib), zero) }[rule.base];
    let basis = raw;
    const explanation: Record<string, unknown> = { rule: rule.code, base: rule.base, rawBase: raw.toString() };
    if (rule.ceiling && basis.gt(rule.ceiling)) { basis = new Decimal(rule.ceiling); explanation.ceilingApplied = rule.ceiling; }
    let amount = zero;
    let rate: Decimal | null = null;
    if (rule.exemptBelow && raw.lte(rule.exemptBelow)) explanation.exempt = true;
    else if (rule.method === 'RATE') { rate = new Decimal(rule.rate!); amount = basis.mul(rate); }
    else if (rule.method === 'FIXED') amount = new Decimal(rule.amount!);
    else {
      let lower = zero;
      const detail: unknown[] = [];
      for (const b of rule.brackets!) {
        const upper = b.upTo === null ? null : new Decimal(b.upTo);
        const slice = (upper ? Decimal.min(basis, upper) : basis).minus(lower);
        if (slice.gt(0)) { const part = slice.mul(b.rate); amount = amount.plus(part); detail.push({ from: lower.toString(), to: b.upTo, rate: b.rate, slice: slice.toString(), amount: part.toString() }); }
        if (upper === null || basis.lte(upper)) break;
        lower = upper;
      }
      explanation.brackets = detail;
    }
    amount = round(amount, rules);
    if (amount.isZero() && !explanation.exempt) continue;
    push({ componentCode: rule.code, label: rule.label, type: rule.type, baseAmount: round(basis, rules), rate, amount, explanation });
    if (rule.type === 'EMPLOYEE_CONTRIBUTION') { employeeContrib = employeeContrib.plus(amount); deductions = deductions.plus(amount); }
    else if (rule.type === 'EMPLOYEE_DEDUCTION') deductions = deductions.plus(amount);
    else employerContrib = employerContrib.plus(amount);
  }

  const net = gross.plus(nonGrossEarnings).minus(deductions);
  if (net.lt(0)) anomalies.push({ code: 'NEGATIVE_NET', severity: 'BLOCKING', message: 'Net à payer négatif : retenues supérieures aux gains' });
  return { ...base, excluded: false, gross, deductions, net, employerCost: gross.plus(employerContrib), items, anomalies };
}

export type { SalarySegment, ItemType };
