-- CreateTable
CREATE TABLE "payroll_variables" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "componentId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "note" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_variables_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payroll_variables_companyId_periodId_idx" ON "payroll_variables"("companyId", "periodId");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_variables_periodId_employeeId_componentId_key" ON "payroll_variables"("periodId", "employeeId", "componentId");

-- AddForeignKey
ALTER TABLE "payroll_variables" ADD CONSTRAINT "payroll_variables_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_variables" ADD CONSTRAINT "payroll_variables_companyId_periodId_fkey" FOREIGN KEY ("companyId", "periodId") REFERENCES "payroll_periods"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_variables" ADD CONSTRAINT "payroll_variables_companyId_employeeId_fkey" FOREIGN KEY ("companyId", "employeeId") REFERENCES "employees"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_variables" ADD CONSTRAINT "payroll_variables_companyId_componentId_fkey" FOREIGN KEY ("companyId", "componentId") REFERENCES "salary_components"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
