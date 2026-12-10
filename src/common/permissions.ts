// ========== Catalogue des permissions (source de vérité, utilisé par le seed et les guards) ==========
export const PERMISSIONS = {
  COMPANY_SETTINGS_MANAGE: 'company.settings.manage',
  USERS_MANAGE: 'users.manage',
  ORGANIZATION_MANAGE: 'organization.manage',
  EMPLOYEES_READ: 'employees.read',
  EMPLOYEES_READ_LIMITED: 'employees.read.limited',
  EMPLOYEES_CREATE: 'employees.create',
  EMPLOYEES_UPDATE: 'employees.update',
  CONTRACTS_READ: 'contracts.read',
  CONTRACTS_MANAGE: 'contracts.manage',
  DOCUMENTS_READ: 'documents.read',
  DOCUMENTS_MANAGE: 'documents.manage',
  COMPENSATION_READ: 'compensation.read',
  COMPENSATION_MANAGE: 'compensation.manage',
  PAYROLL_READ: 'payroll.read',
  PAYROLL_CALCULATE: 'payroll.calculate',
  PAYROLL_SUBMIT: 'payroll.submit',
  PAYROLL_APPROVE: 'payroll.approve',
  PAYROLL_CLOSE: 'payroll.close',
  PAYMENTS_READ: 'payments.read',
  PAYMENTS_CREATE: 'payments.create',
  PAYSLIPS_READ: 'payslips.read',
  PAYSLIPS_MANAGE: 'payslips.manage',
  REPORTS_READ: 'reports.read',
  AUDIT_READ: 'audit.read',
  SELF_READ: 'self.read',
  MEETINGS_READ: 'meetings.read',
  MEETINGS_MANAGE: 'meetings.manage',
  PAYOUTS_READ: 'payouts.read',
  PAYOUTS_SUBMIT: 'payouts.submit',
  PAYOUTS_VALIDATE: 'payouts.validate',
  PAYOUTS_MARK: 'payouts.mark',
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
const P = PERMISSIONS;

// ========== Rôles système par entreprise et permissions par défaut (matrice §3.1 du cahier des charges) ==========
export const SYSTEM_ROLES: Record<string, { name: string; permissions: PermissionCode[] }> = {
  ADMIN: {
    name: 'Administrateur entreprise',
    permissions: [
      P.COMPANY_SETTINGS_MANAGE, P.USERS_MANAGE, P.ORGANIZATION_MANAGE, P.EMPLOYEES_READ,
      P.EMPLOYEES_CREATE, P.EMPLOYEES_UPDATE, P.CONTRACTS_READ, P.CONTRACTS_MANAGE,
      P.DOCUMENTS_READ, P.DOCUMENTS_MANAGE, P.REPORTS_READ, P.AUDIT_READ, P.MEETINGS_READ, P.MEETINGS_MANAGE,
    ],
  },
  HR: {
    name: 'Responsable RH',
    permissions: [
      P.ORGANIZATION_MANAGE, P.EMPLOYEES_READ, P.EMPLOYEES_CREATE, P.EMPLOYEES_UPDATE,
      P.CONTRACTS_READ, P.CONTRACTS_MANAGE, P.DOCUMENTS_READ, P.DOCUMENTS_MANAGE,
      P.PAYSLIPS_READ, P.REPORTS_READ, P.MEETINGS_READ, P.MEETINGS_MANAGE,
      P.PAYOUTS_READ, P.PAYOUTS_SUBMIT, P.PAYOUTS_VALIDATE, P.PAYOUTS_MARK,
    ],
  },
  PAYROLL_MANAGER: {
    name: 'Gestionnaire de paie',
    permissions: [
      P.EMPLOYEES_READ_LIMITED, P.CONTRACTS_READ, P.COMPENSATION_READ, P.COMPENSATION_MANAGE,
      P.PAYROLL_READ, P.PAYROLL_CALCULATE, P.PAYROLL_SUBMIT, P.PAYSLIPS_READ, P.PAYSLIPS_MANAGE,
      P.REPORTS_READ,
    ],
  },
  DIRECTOR: {
    name: 'Directeur / DG',
    permissions: [
      P.EMPLOYEES_READ, P.CONTRACTS_READ, P.COMPENSATION_READ, P.PAYROLL_READ, P.PAYROLL_APPROVE,
      P.PAYMENTS_READ, P.PAYSLIPS_READ, P.REPORTS_READ, P.MEETINGS_READ, P.MEETINGS_MANAGE,
      P.PAYOUTS_READ, P.PAYOUTS_SUBMIT, P.PAYOUTS_VALIDATE,
    ],
  },
  ACCOUNTANT: {
    name: 'Comptable',
    permissions: [
      P.EMPLOYEES_READ_LIMITED, P.COMPENSATION_READ, P.PAYROLL_READ, P.PAYROLL_CLOSE,
      P.PAYMENTS_READ, P.PAYMENTS_CREATE, P.PAYSLIPS_READ, P.REPORTS_READ,
      P.PAYOUTS_READ, P.PAYOUTS_SUBMIT, P.PAYOUTS_VALIDATE,
    ],
  },
  MANAGER: {
    name: 'Manager',
    permissions: [P.EMPLOYEES_READ_LIMITED, P.SELF_READ],
  },
  EMPLOYEE: {
    name: 'Employé',
    permissions: [P.SELF_READ],
  },
};
