import { siteEmployee } from '../common/site.js';
import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { addDaysUTC, parseDay, today } from '../common/dates.js';
import { conflict, notFound } from '../common/errors.js';
import { paged } from '../common/pagination/page.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { setSalaryTx } from '../compensation/salary.util.js';
import type { AppEnv } from '../config/env.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { PasswordService } from '../auth/password.service.js';
import { createTemporaryAccount } from '../common/provisioning.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { MailService } from '../notifications/mail.service.js';
import type { AssignmentDto, ChangeStatusDto, CreateEmployeeDto, EmployeeListQuery, NewAssignmentDto, UpdateEmployeeDto } from './dto/employee.dto.js';

// ========== Transitions de statut autorisées (§7.3) ==========
export const EMPLOYEE_TRANSITIONS: Record<string, string[]> = {
  ACTIVE: ['SUSPENDED', 'NOTICE', 'EXITED'],
  SUSPENDED: ['ACTIVE', 'NOTICE', 'EXITED'],
  NOTICE: ['ACTIVE', 'EXITED'],
  EXITED: [],
};
const SENSITIVE = ['birthDate', 'gender', 'email', 'phone', 'address', 'emergencyContact', 'cnssNumber', 'paymentAccountMasked'] as const;
const CURRENT_ASSIGNMENT = (t: Date) => ({
  where: { effectiveFrom: { lte: t }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: t } }] },
  orderBy: { effectiveFrom: 'desc' as const }, take: 1,
  include: { establishment: { select: { id: true, name: true } }, department: { select: { id: true, name: true } }, position: { select: { id: true, title: true } } },
});

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly contracts: ContractsService,
    private readonly mail: MailService,
    private readonly config: ConfigService<AppEnv, true>, private readonly passwords: PasswordService) {}

  // ========== Périmètre de lecture : un manager seul ne voit que son équipe directe ==========
  private async scope(ctx: AuthContext): Promise<Prisma.EmployeeWhereInput> {
    const broad = ctx.roles.some((r) => ['ADMIN', 'HR', 'PAYROLL_MANAGER', 'DIRECTOR', 'ACCOUNTANT'].includes(r));
    if (broad || !ctx.roles.includes('MANAGER')) return {};
    const me = await this.prisma.employee.findFirst({ where: { companyId: ctx.companyId!, userId: ctx.userId }, select: { id: true } });
    return { assignments: { some: { managerEmployeeId: me?.id ?? '00000000-0000-0000-0000-000000000000', effectiveTo: null } } };
  }

  private full(ctx: AuthContext) {
    return ctx.permissions.includes(P.EMPLOYEES_READ);
  }

  // ========== Projection : données personnelles sensibles réservées à employees.read ==========
  private project<T extends Record<string, unknown>>(e: T, ctx: AuthContext) {
    if (this.full(ctx)) return e;
    const copy: Record<string, unknown> = { ...e };
    for (const k of SENSITIVE) delete copy[k];
    return copy;
  }

  async list(ctx: AuthContext, q: EmployeeListQuery) {
    const t = today();
    const where: Prisma.EmployeeWhereInput = {
      AND: [
        { companyId: ctx.companyId! },
        await this.scope(ctx),
        siteEmployee(ctx),
        q.status ? { status: q.status as never } : {},
        q.search ? { OR: [{ lastName: { contains: q.search, mode: 'insensitive' } }, { firstName: { contains: q.search, mode: 'insensitive' } }, { employeeNumber: { contains: q.search, mode: 'insensitive' } }] } : {},
        q.departmentId || q.establishmentId || q.positionId
          ? { assignments: { some: { effectiveTo: null, ...(q.departmentId ? { departmentId: q.departmentId } : {}), ...(q.establishmentId ? { establishmentId: q.establishmentId } : {}), ...(q.positionId ? { positionId: q.positionId } : {}) } } }
          : {},
      ],
    };
    const order = q.sort ?? 'lastName';
    const [rows, total] = await Promise.all([
      this.prisma.employee.findMany({
        where, orderBy: [{ [order]: q.dir ?? 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: {
          id: true, employeeNumber: true, firstName: true, lastName: true, status: true, hireDate: true,
          ...(this.full(ctx) ? { email: true, phone: true } : {}),
          assignments: CURRENT_ASSIGNMENT(t),
          contracts: { where: { status: 'ACTIVE' }, select: { contractType: true, endDate: true }, take: 1, orderBy: { startDate: 'desc' } },
        },
      }),
      this.prisma.employee.count({ where }),
    ]);
    const items = rows.map(({ assignments, contracts, ...e }) => ({ ...e, assignment: assignments[0] ?? null, contract: contracts[0] ?? null }));
    return paged(items, total, q, { status: q.status, departmentId: q.departmentId, establishmentId: q.establishmentId, positionId: q.positionId, search: q.search });
  }

  async get(ctx: AuthContext, id: string) {
    const t = today();
    const e = await this.prisma.employee.findFirst({
      where: { AND: [{ id, companyId: ctx.companyId! }, await this.scope(ctx)] },
      include: {
        assignments: CURRENT_ASSIGNMENT(t),
        contracts: { where: { status: 'ACTIVE' }, select: { id: true, contractType: true, startDate: true, endDate: true }, take: 1, orderBy: { startDate: 'desc' } },
      },
    });
    if (!e) throw notFound();
    const { assignments, contracts, userId, ...rest } = e;
    const seniorityDays = Math.floor((t.getTime() - e.hireDate.getTime()) / 86_400_000);
    return this.project({ ...rest, hasPortalAccess: !!userId, assignment: assignments[0] ?? null, contract: contracts[0] ?? null, seniorityDays }, ctx);
  }

  async create(ctx: AuthContext, dto: CreateEmployeeDto) {
    const companyId = ctx.companyId!;
    if (dto.initialSalary && !ctx.permissions.includes(P.COMPENSATION_MANAGE)) {
      throw new ForbiddenException({ code: 'SALARY_FIELD_PROTECTED', message: 'La rémunération initiale exige la permission compensation.manage' });
    }
    if (dto.inviteToPortal && !dto.email) throw new BadRequestException({ code: 'EMAIL_REQUIRED', message: 'Une adresse e-mail est requise pour inviter l\'employé' });
    await this.assertAssignmentRefs(ctx, dto.assignment);
    const hireDate = parseDay(dto.hireDate, 'hireDate');

    let created: { id: string; employeeNumber: string } | undefined;
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      try {
        created = await this.prisma.$transaction(async (tx) => {
          const employeeNumber = dto.employeeNumber ?? (await this.nextNumber(tx, companyId));
          const emp = await tx.employee.create({
            data: {
              companyId, employeeNumber, firstName: dto.firstName, lastName: dto.lastName, birthDate: dto.birthDate ? parseDay(dto.birthDate) : null, gender: dto.gender,
              email: dto.email?.toLowerCase(), phone: dto.phone, address: dto.address, hireDate, emergencyContact: dto.emergencyContact, cnssNumber: dto.cnssNumber,
            },
          });
          await tx.employeeAssignment.create({ data: { companyId, employeeId: emp.id, ...dto.assignment, effectiveFrom: hireDate, createdById: ctx.userId } });
          if (dto.contract) await this.contracts.createTx(tx, ctx, emp.id, dto.contract);
          if (dto.initialSalary) await setSalaryTx(tx, { companyId, employeeId: emp.id, baseSalary: dto.initialSalary.baseSalary, effectiveFrom: hireDate, actorId: ctx.userId, reason: 'Rémunération initiale' });
          await tx.employeeHistory.create({ data: { companyId, employeeId: emp.id, eventType: 'HIRED', payload: { hireDate: dto.hireDate }, actorId: ctx.userId } });
          return emp;
        });
      } catch (e) {
        // ========== Matricule généré en collision : nouvel essai ; matricule imposé : 409 ==========
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          if (dto.employeeNumber) throw conflict('DUPLICATE_EMPLOYEE_NUMBER', 'Ce matricule existe déjà dans l\'entreprise');
          continue;
        }
        throw e;
      }
    }
    if (!created) throw conflict('NUMBER_GENERATION', 'Impossible de générer un matricule, réessayez');
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'employee.create', resourceType: 'Employee', resourceId: created.id });
    if (dto.inviteToPortal) await this.invite(ctx, created.id);
    return this.get(ctx, created.id);
  }

  async update(ctx: AuthContext, id: string, dto: UpdateEmployeeDto) {
    const before = await this.mustFind(ctx, id);
    const data: Prisma.EmployeeUpdateInput = {
      firstName: dto.firstName, lastName: dto.lastName, gender: dto.gender, email: dto.email?.toLowerCase(), phone: dto.phone, address: dto.address,
      cnssNumber: dto.cnssNumber, emergencyContact: dto.emergencyContact,
      birthDate: dto.birthDate ? parseDay(dto.birthDate) : undefined, hireDate: dto.hireDate ? parseDay(dto.hireDate) : undefined,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({ where: { id }, data });
      // ========== Historique : noms des champs modifiés ; valeurs conservées uniquement pour les champs non sensibles ==========
      const changed = Object.keys(dto) as (keyof UpdateEmployeeDto)[];
      const payload: Record<string, unknown> = { fields: changed };
      for (const k of ['firstName', 'lastName'] as const) if (dto[k] !== undefined) payload[k] = { from: before[k], to: dto[k] };
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId: id, eventType: 'UPDATED', payload: payload as Prisma.InputJsonValue, actorId: ctx.userId } });
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'employee.update', resourceType: 'Employee', resourceId: id, metadata: { fields: Object.keys(dto) } });
    return this.get(ctx, id);
  }

  // ========== Changement de statut : transitions contrôlées ; sortie => contrats clôturés et accès suspendu ==========
  async changeStatus(ctx: AuthContext, id: string, dto: ChangeStatusDto) {
    const e = await this.mustFind(ctx, id);
    if (!EMPLOYEE_TRANSITIONS[e.status].includes(dto.status)) throw conflict('INVALID_TRANSITION', `Transition ${e.status} -> ${dto.status} interdite`);
    if (dto.status === 'EXITED' && !dto.exitDate) throw new BadRequestException({ code: 'EXIT_DATE_REQUIRED', message: 'La date de sortie est obligatoire' });
    const exitDate = dto.exitDate ? parseDay(dto.exitDate, 'exitDate') : null;
    if (exitDate && exitDate < e.hireDate) throw conflict('EXIT_BEFORE_HIRE', 'La date de sortie précède l\'embauche');
    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({ where: { id }, data: { status: dto.status, exitDate: dto.status === 'EXITED' ? exitDate : null } });
      if (dto.status === 'EXITED' && exitDate) {
        await tx.employmentContract.updateMany({ where: { companyId: ctx.companyId!, employeeId: id, status: 'ACTIVE' }, data: { status: 'TERMINATED', endDate: exitDate } });
        if (e.userId) await tx.companyMembership.updateMany({ where: { companyId: ctx.companyId!, userId: e.userId }, data: { status: 'SUSPENDED' } });
      }
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId: id, eventType: 'STATUS_CHANGED', payload: { from: e.status, to: dto.status, reason: dto.reason, exitDate: dto.exitDate }, actorId: ctx.userId } });
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'employee.status', resourceType: 'Employee', resourceId: id, metadata: { from: e.status, to: dto.status } });
    return this.get(ctx, id);
  }

  // ========== Nouvelle affectation : clôture la précédente la veille, historique conservé ==========
  async assign(ctx: AuthContext, id: string, dto: NewAssignmentDto) {
    await this.mustFind(ctx, id);
    await this.assertAssignmentRefs(ctx, dto);
    const from = parseDay(dto.effectiveFrom, 'effectiveFrom');
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.employeeAssignment.findFirst({ where: { companyId: ctx.companyId!, employeeId: id, effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } });
      if (current) {
        if (from <= current.effectiveFrom) throw conflict('ASSIGNMENT_DATE', 'La date d\'effet doit être postérieure à l\'affectation en cours');
        await tx.employeeAssignment.update({ where: { id: current.id }, data: { effectiveTo: addDaysUTC(from, -1) } });
      }
      const { effectiveFrom: _ignored, ...refs } = dto;
      void _ignored;
      await tx.employeeAssignment.create({ data: { companyId: ctx.companyId!, employeeId: id, ...refs, effectiveFrom: from, createdById: ctx.userId } });
      await tx.employeeHistory.create({ data: { companyId: ctx.companyId!, employeeId: id, eventType: 'ASSIGNED', payload: { ...refs, effectiveFrom: dto.effectiveFrom }, actorId: ctx.userId } });
    });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'employee.assign', resourceType: 'Employee', resourceId: id });
    return this.assignments(ctx, id);
  }

  async assignments(ctx: AuthContext, id: string) {
    await this.mustFind(ctx, id);
    return this.prisma.employeeAssignment.findMany({
      where: { companyId: ctx.companyId!, employeeId: id }, orderBy: { effectiveFrom: 'desc' },
      include: { establishment: { select: { name: true } }, department: { select: { name: true } }, position: { select: { title: true } } },
    });
  }

  async history(ctx: AuthContext, id: string) {
    await this.mustFind(ctx, id);
    return this.prisma.employeeHistory.findMany({ where: { companyId: ctx.companyId!, employeeId: id }, orderBy: { occurredAt: 'desc' }, take: 200 });
  }

  // ========== Invitation à l'espace employé : lie le compte à la fiche à l'acceptation ==========
  async invite(ctx: AuthContext, id: string) {
    const e = await this.mustFind(ctx, id);
    if (!e.email) throw new BadRequestException({ code: 'EMAIL_REQUIRED', message: 'Adresse e-mail manquante' });
    if (e.userId) throw conflict('ALREADY_LINKED', 'Cet employé a déjà un accès');
    const token = randomBytes(32).toString('base64url');
    await this.prisma.$transaction(async (tx) => {
      await tx.invitation.updateMany({ where: { companyId: ctx.companyId!, employeeId: id, acceptedAt: null }, data: { expiresAt: new Date() } });
      await tx.invitation.create({
        data: {
          companyId: ctx.companyId!, email: e.email!, firstName: e.firstName, lastName: e.lastName, roleCodes: ['EMPLOYEE'], employeeId: id,
          tokenHash: createHash('sha256').update(token).digest('hex'), invitedById: ctx.userId, expiresAt: new Date(Date.now() + 7 * 86_400_000),
        },
      });
    });
    await this.mail.send(e.email, 'Votre espace employé Averi', `${this.config.get('WEB_ORIGIN', { infer: true })}/accept-invitation?token=${token}\nCe lien expire dans 7 jours.`);
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'employee.invite', resourceType: 'Employee', resourceId: id });
    return { invited: e.email };
  }

  // ========== Accès à l'espace employé : compte avec mot de passe provisoire, ou rattachement d'un membre existant ==========
  async createAccount(ctx: AuthContext, id: string, temporaryPassword: string) {
    const e = await this.mustFind(ctx, id);
    const companyId = ctx.companyId!;
    if (!e.email) throw new BadRequestException({ code: 'EMAIL_REQUIRED', message: 'Ajoutez d\'abord une adresse e-mail à cet employé' });
    if (e.userId) throw conflict('ALREADY_LINKED', 'Cet employé a déjà un accès');
    const email = e.email.toLowerCase();
    const passwordHash = await this.passwords.hash(temporaryPassword);
    const created = await this.prisma.$transaction(async (tx) => {
      // ========== Déjà membre de CETTE entreprise : on rattache, sans toucher à son mot de passe ==========
      const member = await tx.companyMembership.findFirst({ where: { companyId, status: 'ACTIVE', user: { email } } });
      if (member) {
        const role = await tx.role.findUniqueOrThrow({ where: { companyId_code: { companyId, code: 'EMPLOYEE' } } });
        await tx.membershipRole.createMany({ data: [{ companyId, membershipId: member.id, roleId: role.id }], skipDuplicates: true });
        await tx.employee.update({ where: { id }, data: { userId: member.userId } });
        return false;
      }
      const user = await createTemporaryAccount(tx, { companyId, email, firstName: e.firstName, lastName: e.lastName, passwordHash, roleCodes: ['EMPLOYEE'] });
      await tx.employee.update({ where: { id }, data: { userId: user.id } });
      return true;
    });
    await this.audit.log({ actorId: ctx.userId, companyId, action: 'employee.account.create', resourceType: 'Employee', resourceId: id });
    return { email, passwordCreated: created };
  }

  async deactivateAccess(ctx: AuthContext, id: string) {
    const e = await this.mustFind(ctx, id);
    if (!e.userId) throw conflict('NO_ACCESS', 'Cet employé n\'a pas d\'accès');
    await this.prisma.companyMembership.updateMany({ where: { companyId: ctx.companyId!, userId: e.userId }, data: { status: 'SUSPENDED' } });
    await this.audit.log({ actorId: ctx.userId, companyId: ctx.companyId, action: 'employee.access.deactivate', resourceType: 'Employee', resourceId: id });
    return { ok: true };
  }

  private async mustFind(ctx: AuthContext, id: string) {
    const e = await this.prisma.employee.findFirst({ where: { AND: [{ id, companyId: ctx.companyId! }, await this.scope(ctx)] } });
    if (!e) throw notFound();
    return e;
  }

  private async nextNumber(tx: Prisma.TransactionClient, companyId: string) {
    const count = await tx.employee.count({ where: { companyId } });
    return `M-${String(count + 1).padStart(4, '0')}`;
  }

  // ========== Établissement, département, poste et manager doivent appartenir à l'entreprise ET être actifs ==========
  private async assertAssignmentRefs(ctx: AuthContext, a: AssignmentDto) {
    const companyId = ctx.companyId!;
    const [est, dep, pos, mgr] = await Promise.all([
      this.prisma.establishment.findFirst({ where: { id: a.establishmentId, companyId, isActive: true }, select: { id: true } }),
      this.prisma.department.findFirst({ where: { id: a.departmentId, companyId, isActive: true }, select: { id: true } }),
      this.prisma.position.findFirst({ where: { id: a.positionId, companyId, isActive: true }, select: { id: true } }),
      a.managerEmployeeId ? this.prisma.employee.findFirst({ where: { id: a.managerEmployeeId, companyId }, select: { id: true } }) : Promise.resolve({ id: 'ok' }),
    ]);
    if (!est || !dep || !pos || !mgr) throw notFound();
  }
}
