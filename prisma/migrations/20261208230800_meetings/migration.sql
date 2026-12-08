-- AlterTable
ALTER TABLE "company_settings" ADD COLUMN     "meetingTime" TEXT,
ADD COLUMN     "meetingWeekday" INTEGER;

-- CreateTable
CREATE TABLE "meetings" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "activityFrom" DATE NOT NULL,
    "activityTo" DATE NOT NULL,
    "planFrom" DATE NOT NULL,
    "planTo" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meetings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meeting_participations" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "meetingId" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "presentAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "activities" JSONB NOT NULL DEFAULT '[]',
    "plans" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_participations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meetings_companyId_id_key" ON "meetings"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meetings_companyId_date_key" ON "meetings"("companyId", "date");

-- CreateIndex
CREATE INDEX "meeting_participations_companyId_meetingId_idx" ON "meeting_participations"("companyId", "meetingId");

-- CreateIndex
CREATE UNIQUE INDEX "meeting_participations_meetingId_employeeId_key" ON "meeting_participations"("meetingId", "employeeId");

-- AddForeignKey
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_participations" ADD CONSTRAINT "meeting_participations_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_participations" ADD CONSTRAINT "meeting_participations_companyId_meetingId_fkey" FOREIGN KEY ("companyId", "meetingId") REFERENCES "meetings"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_participations" ADD CONSTRAINT "meeting_participations_companyId_employeeId_fkey" FOREIGN KEY ("companyId", "employeeId") REFERENCES "employees"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ========== Nouvelles permissions, attribuées aux rôles système existants (administrateur, RH, DG) ==========
INSERT INTO "permissions" ("id", "code")
SELECT gen_random_uuid(), v.code FROM (VALUES ('meetings.read'), ('meetings.manage')) AS v(code)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."code" IN ('meetings.read', 'meetings.manage')
WHERE r."isSystem" AND r."code" IN ('ADMIN', 'HR', 'DIRECTOR')
ON CONFLICT DO NOTHING;
