import { calculatePayroll, validateRuleParameters } from './engine.js';
import type { EngineInput, RuleParameters } from './types.js';

// ========== Cas de référence MATHÉMATIQUES sur règles FICTIVES : ils prouvent le calcul, pas la conformité légale ==========
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const RULES: RuleParameters = {
  warning: 'FICTIF',
  rounding: { method: 'HALF_UP', scale: 0 },
  prorata: { method: 'CALENDAR_DAYS' },
  rules: [
    { code: 'COT_SAL', label: 'Cotisation salariale (fictive)', type: 'EMPLOYEE_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.05', ceiling: '500000' },
    { code: 'IMPOT', label: 'Impôt (fictif)', type: 'EMPLOYEE_DEDUCTION', base: 'NET_TAXABLE', method: 'BRACKETS', brackets: [{ upTo: '100000', rate: '0' }, { upTo: '300000', rate: '0.1' }, { upTo: null, rate: '0.2' }] },
    { code: 'COT_PAT', label: 'Cotisation patronale (fictive)', type: 'EMPLOYER_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.1', ceiling: '500000' },
  ],
};
const make = (over: Partial<EngineInput> = {}): EngineInput => ({
  period: { year: 2026, month: 6 },
  employee: { id: 'e1', hireDate: d('2020-01-01'), exitDate: null, status: 'ACTIVE' },
  contracts: [{ type: 'CDI', startDate: d('2020-01-01'), endDate: null, status: 'ACTIVE' }],
  salaries: [{ from: d('2020-01-01'), to: null, amount: '200000' }],
  components: [], rules: RULES, ruleSet: { code: 'TEST', version: 1, isDemo: false }, ...over,
});

describe('moteur de paie (règles fictives)', () => {
  it('salaire fixe : cotisation, barème progressif, net et coût employeur', () => {
    const r = calculatePayroll(make());
    expect(r.gross.toString()).toBe('200000');
    // ========== Cotisation 5 % = 10000 ; imposable net = 190000 ; barème : 0 sur 100000 + 10 % de 90000 = 9000 ==========
    expect(r.items.find((i) => i.componentCode === 'COT_SAL')!.amount.toString()).toBe('10000');
    expect(r.items.find((i) => i.componentCode === 'IMPOT')!.amount.toString()).toBe('9000');
    expect(r.deductions.toString()).toBe('19000');
    expect(r.net.toString()).toBe('181000');
    expect(r.employerCost.toString()).toBe('220000');
    expect(r.anomalies).toEqual([]);
  });

  it('plafond d\'assiette appliqué', () => {
    const r = calculatePayroll(make({ salaries: [{ from: d('2020-01-01'), to: null, amount: '800000' }] }));
    const cot = r.items.find((i) => i.componentCode === 'COT_SAL')!;
    expect(cot.amount.toString()).toBe('25000');
    expect(cot.explanation.ceilingApplied).toBe('500000');
  });

  it('primes imposables, gains hors brut et retenues manuelles', () => {
    const r = calculatePayroll(make({
      components: [
        { code: 'PRIME', label: 'Prime', type: 'EARNING', nature: 'VARIABLE', inGross: true, taxable: true, amount: '50000' },
        { code: 'TRANSPORT', label: 'Remboursement', type: 'EARNING', nature: 'VARIABLE', inGross: false, taxable: false, amount: '10000' },
        { code: 'AVANCE', label: 'Avance', type: 'EMPLOYEE_DEDUCTION', nature: 'VARIABLE', inGross: false, taxable: false, amount: '20000' },
        { code: 'LOGEMENT', label: 'Avantage', type: 'INFORMATION', nature: 'VARIABLE', inGross: false, taxable: false, amount: '5000' },
      ],
    }));
    expect(r.gross.toString()).toBe('250000');
    // ========== net = 250000 + 10000 - 12500 (cot) - 15000 (impôt: 10 % de 137500-100000... voir détail) - 20000 ==========
    const impot = r.items.find((i) => i.componentCode === 'IMPOT')!.amount;
    expect(r.net.toString()).toBe(new (r.net.constructor as typeof import('decimal.js').Decimal)(250000 + 10000 - 12500 - 20000).minus(impot).toString());
    expect(r.items.find((i) => i.componentCode === 'LOGEMENT')).toBeTruthy();
  });

  it('entrée en cours de période : prorata calendaire (16 jours sur 30)', () => {
    const r = calculatePayroll(make({ employee: { id: 'e', hireDate: d('2026-06-15'), exitDate: null, status: 'ACTIVE' }, contracts: [{ type: 'CDD', startDate: d('2026-06-15'), endDate: null, status: 'ACTIVE' }] }));
    expect(r.calculation.employedDays).toBe(16);
    expect(r.items[0].amount.toString()).toBe('106667');
  });

  it('sortie en cours de période', () => {
    const r = calculatePayroll(make({ employee: { id: 'e', hireDate: d('2020-01-01'), exitDate: d('2026-06-10'), status: 'EXITED' } }));
    expect(r.calculation.employedDays).toBe(10);
    expect(r.items[0].amount.toString()).toBe('66667');
  });

  it('changement de salaire en cours de période : moyenne pondérée par les jours', () => {
    const r = calculatePayroll(make({ salaries: [{ from: d('2020-01-01'), to: d('2026-06-15'), amount: '150000' }, { from: d('2026-06-16'), to: null, amount: '300000' }] }));
    // ========== 15 jours à 150000 + 15 jours à 300000, sur 30 jours = 225000 ==========
    expect(r.items[0].amount.toString()).toBe('225000');
  });

  it('exclut un employé non encore embauché ou déjà parti', () => {
    expect(calculatePayroll(make({ employee: { id: 'e', hireDate: d('2026-07-01'), exitDate: null, status: 'ACTIVE' } })).excluded).toBe(true);
    expect(calculatePayroll(make({ employee: { id: 'e', hireDate: d('2020-01-01'), exitDate: d('2026-05-31'), status: 'EXITED' } })).excluded).toBe(true);
  });

  it('anomalies bloquantes : pas de contrat, contrat expiré, pas de salaire, net négatif', () => {
    expect(calculatePayroll(make({ contracts: [] })).anomalies.map((a) => a.code)).toContain('NO_CONTRACT');
    expect(calculatePayroll(make({ contracts: [{ type: 'CDD', startDate: d('2020-01-01'), endDate: d('2026-03-31'), status: 'EXPIRED' }] })).anomalies.map((a) => a.code)).toContain('NO_CONTRACT');
    expect(calculatePayroll(make({ salaries: [] })).anomalies.map((a) => a.code)).toContain('NO_SALARY');
    const neg = calculatePayroll(make({ components: [{ code: 'SAISIE', label: 'Saisie', type: 'EMPLOYEE_DEDUCTION', nature: 'VARIABLE', inGross: false, taxable: false, amount: '999999' }] }));
    expect(neg.anomalies.find((a) => a.code === 'NEGATIVE_NET')!.severity).toBe('BLOCKING');
  });

  it('contrat brouillon ignoré ; couverture partielle signalée', () => {
    expect(calculatePayroll(make({ contracts: [{ type: 'CDI', startDate: d('2020-01-01'), endDate: null, status: 'DRAFT' }] })).anomalies.map((a) => a.code)).toContain('NO_CONTRACT');
    const partial = calculatePayroll(make({ contracts: [{ type: 'CDD', startDate: d('2020-01-01'), endDate: d('2026-06-20'), status: 'ACTIVE' }] }));
    expect(partial.anomalies.map((a) => a.code)).toContain('PARTIAL_CONTRACT_COVERAGE');
  });

  it('jeu de règles de démonstration signalé dans chaque résultat', () => {
    const r = calculatePayroll(make({ ruleSet: { code: 'DEMO', version: 1, isDemo: true } }));
    expect(r.anomalies.find((a) => a.code === 'DEMO_RULES')!.severity).toBe('WARNING');
  });

  it('reproductible : mêmes entrées, mêmes sorties', () => {
    const a = JSON.stringify(calculatePayroll(make()));
    const b = JSON.stringify(calculatePayroll(make()));
    expect(a).toBe(b);
  });

  it('arrondis : HALF_UP, HALF_EVEN, DOWN, UP', () => {
    const rule = (method: 'HALF_UP' | 'HALF_EVEN' | 'DOWN' | 'UP'): RuleParameters => ({
      rounding: { method, scale: 0 }, prorata: { method: 'NONE' },
      rules: [{ code: 'C', label: 'c', type: 'EMPLOYEE_CONTRIBUTION', base: 'GROSS', method: 'RATE', rate: '0.0005' }],
    });
    const amount = (m: 'HALF_UP' | 'HALF_EVEN' | 'DOWN' | 'UP', salary: string) =>
      calculatePayroll(make({ rules: rule(m), salaries: [{ from: d('2020-01-01'), to: null, amount: salary }] })).items.find((i) => i.componentCode === 'C')?.amount.toString() ?? '0';
    expect(amount('HALF_UP', '1000')).toBe('1');   // 0.5
    expect(amount('HALF_EVEN', '1000')).toBe('0'); // 0.5 -> 0
    expect(amount('HALF_EVEN', '3000')).toBe('2'); // 1.5 -> 2
    expect(amount('DOWN', '3900')).toBe('1');      // 1.95
    expect(amount('UP', '2100')).toBe('2');        // 1.05
  });

  it('exonération sous un seuil et montant fixe', () => {
    const rules: RuleParameters = {
      rounding: { method: 'HALF_UP', scale: 0 }, prorata: { method: 'NONE' },
      rules: [{ code: 'X', label: 'x', type: 'EMPLOYEE_DEDUCTION', base: 'GROSS', method: 'FIXED', amount: '1000', exemptBelow: '250000' }],
    };
    const exempt = calculatePayroll(make({ rules })).items.find((i) => i.componentCode === 'X')!;
    expect(exempt.amount.toString()).toBe('0');
    expect(exempt.explanation.exempt).toBe(true);
    const high = calculatePayroll(make({ rules, salaries: [{ from: d('2020-01-01'), to: null, amount: '300000' }] }));
    expect(high.items.find((i) => i.componentCode === 'X')!.amount.toString()).toBe('1000');
  });

  it('propriété : net = brut + hors-brut - retenues, pour de nombreux salaires', () => {
    for (let s = 50000; s <= 900000; s += 37500) {
      const r = calculatePayroll(make({ salaries: [{ from: d('2020-01-01'), to: null, amount: String(s) }] }));
      expect(r.net.toString()).toBe(r.gross.minus(r.deductions).toString());
      expect(r.employerCost.gte(r.gross)).toBe(true);
    }
  });
});

describe('validation des paramètres de règles', () => {
  it('accepte un jeu valide', () => expect(() => validateRuleParameters(RULES)).not.toThrow());
  it.each([
    [{ rounding: { method: 'X', scale: 0 }, prorata: { method: 'NONE' }, rules: [] }],
    [{ rounding: { method: 'UP', scale: 9 }, prorata: { method: 'NONE' }, rules: [] }],
    [{ rounding: { method: 'UP', scale: 0 }, prorata: { method: 'NONE' } }],
    [{ rounding: { method: 'UP', scale: 0 }, prorata: { method: 'NONE' }, rules: [{ code: 'A', label: 'a', type: 'EMPLOYEE_CONTRIBUTION', base: 'GROSS', method: 'RATE' }] }],
    [{ rounding: { method: 'UP', scale: 0 }, prorata: { method: 'NONE' }, rules: [{ code: 'A', label: 'a', type: 'EMPLOYEE_DEDUCTION', base: 'GROSS', method: 'BRACKETS', brackets: [{ upTo: '5', rate: '0' }, { upTo: '3', rate: '0.1' }] }] }],
    [{ rounding: { method: 'UP', scale: 0 }, prorata: { method: 'NONE' }, rules: [{ code: 'A', label: 'a', type: 'EMPLOYEE_DEDUCTION', base: 'GROSS', method: 'BRACKETS', brackets: [{ upTo: null, rate: '0' }, { upTo: '3', rate: '0.1' }] }] }],
  ])('refuse des paramètres incohérents %#', (p) => expect(() => validateRuleParameters(p)).toThrow());
});
