-- CreateEnum
CREATE TYPE "PayoutListStatus" AS ENUM ('PENDING_VALIDATION', 'VALIDATED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'PAYOUT_TO_VALIDATE';
ALTER TYPE "NotificationType" ADD VALUE 'PAYOUT_DECIDED';

-- CreateTable
CREATE TABLE "payout_lists" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "status" "PayoutListStatus" NOT NULL DEFAULT 'PENDING_VALIDATION',
    "note" TEXT,
    "submittedById" UUID NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "payout_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_lines" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "listId" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "baseSalary" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "paidById" UUID,

    CONSTRAINT "payout_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payout_lists_companyId_status_idx" ON "payout_lists"("companyId", "status");

-- CreateIndex
CREATE INDEX "payout_lists_companyId_month_idx" ON "payout_lists"("companyId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "payout_lists_companyId_id_key" ON "payout_lists"("companyId", "id");

-- CreateIndex
CREATE INDEX "payout_lines_companyId_employeeId_idx" ON "payout_lines"("companyId", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "payout_lines_listId_employeeId_key" ON "payout_lines"("listId", "employeeId");

-- AddForeignKey
ALTER TABLE "payout_lists" ADD CONSTRAINT "payout_lists_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_companyId_listId_fkey" FOREIGN KEY ("companyId", "listId") REFERENCES "payout_lists"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_companyId_employeeId_fkey" FOREIGN KEY ("companyId", "employeeId") REFERENCES "employees"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ========== Nouvelles permissions des listes de paiement, attribuées aux rôles système existants ==========
INSERT INTO "permissions" ("id", "code")
SELECT gen_random_uuid(), v.code FROM (VALUES ('payouts.read'), ('payouts.submit'), ('payouts.validate'), ('payouts.mark')) AS v(code)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON
  (r."code" = 'HR' AND p."code" IN ('payouts.read', 'payouts.submit', 'payouts.mark'))
  OR (r."code" = 'ACCOUNTANT' AND p."code" IN ('payouts.read', 'payouts.submit'))
  OR (r."code" = 'DIRECTOR' AND p."code" IN ('payouts.read', 'payouts.submit', 'payouts.validate'))
WHERE r."isSystem"
ON CONFLICT DO NOTHING;
