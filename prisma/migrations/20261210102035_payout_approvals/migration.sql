-- CreateEnum
CREATE TYPE "PayoutCapacity" AS ENUM ('COMPANY', 'HR', 'ACCOUNTING');

-- CreateTable
CREATE TABLE "payout_approvals" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "listId" UUID NOT NULL,
    "capacity" "PayoutCapacity" NOT NULL,
    "userId" UUID NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payout_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payout_approvals_listId_capacity_key" ON "payout_approvals"("listId", "capacity");

-- AddForeignKey
ALTER TABLE "payout_approvals" ADD CONSTRAINT "payout_approvals_companyId_listId_fkey" FOREIGN KEY ("companyId", "listId") REFERENCES "payout_lists"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ========== La RH et la comptable valident aussi (en plus du DG) ==========
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."code" = 'payouts.validate'
WHERE r."isSystem" AND r."code" IN ('HR', 'ACCOUNTANT')
ON CONFLICT DO NOTHING;
