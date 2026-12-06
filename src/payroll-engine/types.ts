import type { Decimal } from 'decimal.js';

// ========== Types du moteur de paie : pur, sans NestJS ni Prisma ==========
export type RoundingMethod = 'HALF_UP' | 'HALF_EVEN' | 'DOWN' | 'UP';
export type ItemType = 'EARNING' | 'EMPLOYEE_DEDUCTION' | 'EMPLOYEE_CONTRIBUTION' | 'EMPLOYER_CONTRIBUTION' | 'INFORMATION';

export interface RuleDef {
  code: string;
  label: string;
  type: 'EMPLOYEE_CONTRIBUTION' | 'EMPLOYER_CONTRIBUTION' | 'EMPLOYEE_DEDUCTION';
  // ========== Assiette : GROSS, TAXABLE_GROSS, BASE_SALARY ou NET_TAXABLE (imposable après cotisations salariales déjà calculées) ==========
  base: 'GROSS' | 'TAXABLE_GROSS' | 'BASE_SALARY' | 'NET_TAXABLE';
  method: 'RATE' | 'BRACKETS' | 'FIXED';
  rate?: string;
  ceiling?: string;
  exemptBelow?: string;
  brackets?: { upTo: string | null; rate: string }[];
  amount?: string;
}

export interface RuleParameters {
  warning?: string;
  rounding: { method: RoundingMethod; scale: number };
  prorata: { method: 'CALENDAR_DAYS' | 'NONE' };
  rules: RuleDef[];
}

export interface SalarySegment { from: Date; to: Date | null; amount: string }
export interface ComponentInput {
  code: string;
  label: string;
  type: ItemType;
  nature: 'FIXED' | 'VARIABLE';
  inGross: boolean;
  taxable: boolean;
  // ========== FIXED : segments datés ; VARIABLE : un seul montant pour la période ==========
  segments?: SalarySegment[];
  amount?: string;
}
export interface ContractInput { type: string; startDate: Date; endDate: Date | null; status: string }

export interface EngineInput {
  period: { year: number; month: number };
  employee: { id: string; hireDate: Date; exitDate: Date | null; status: string };
  contracts: ContractInput[];
  salaries: SalarySegment[];
  components: ComponentInput[];
  rules: RuleParameters;
  // ========== Jeu de règles : sa version est conservée dans le snapshot ==========
  ruleSet: { code: string; version: number; isDemo: boolean };
}

export interface EngineItem {
  componentCode: string;
  label: string;
  type: ItemType;
  baseAmount: Decimal;
  rate: Decimal | null;
  amount: Decimal;
  explanation: Record<string, unknown>;
  sortOrder: number;
}

export interface Anomaly { code: string; severity: 'BLOCKING' | 'WARNING'; message: string }

export interface EngineResult {
  excluded: boolean;
  gross: Decimal;
  deductions: Decimal;
  net: Decimal;
  employerCost: Decimal;
  items: EngineItem[];
  anomalies: Anomaly[];
  calculation: { engine: string; employedDays: number; daysInPeriod: number; prorataFactor: string; ruleSet: { code: string; version: number; isDemo: boolean } };
}
