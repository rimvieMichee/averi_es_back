-- ========== Verrouillage des valeurs de paie après approbation ==========
CREATE OR REPLACE FUNCTION averi_payroll_frozen() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" IN ('APPROVED','PARTIALLY_PAID','PAID','ADJUSTED') THEN
      RAISE EXCEPTION 'Paie verrouillee : suppression interdite (%)', OLD."status";
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" IN ('APPROVED','PARTIALLY_PAID','PAID','ADJUSTED') THEN
    IF NEW."grossAmount" IS DISTINCT FROM OLD."grossAmount" OR NEW."deductions" IS DISTINCT FROM OLD."deductions"
       OR NEW."netAmount" IS DISTINCT FROM OLD."netAmount" OR NEW."employerCost" IS DISTINCT FROM OLD."employerCost"
       OR NEW."inputSnapshot" IS DISTINCT FROM OLD."inputSnapshot" OR NEW."periodId" <> OLD."periodId" OR NEW."employeeId" <> OLD."employeeId" THEN
      RAISE EXCEPTION 'Paie verrouillee : les montants approuves ne se modifient pas (ajustement requis)';
    END IF;
    IF NEW."status" IN ('DRAFT','CALCULATED') THEN
      RAISE EXCEPTION 'Paie verrouillee : retour a un etat de brouillon interdit';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER payrolls_frozen BEFORE UPDATE OR DELETE ON "payrolls" FOR EACH ROW EXECUTE FUNCTION averi_payroll_frozen();

-- ========== Une période approuvée ne change plus de règles ni de mois ; une période clôturée est définitive ==========
CREATE OR REPLACE FUNCTION averi_period_frozen() RETURNS trigger AS $$
BEGIN
  IF OLD."status" IN ('APPROVED','PAYMENT_IN_PROGRESS','CLOSED') THEN
    IF NEW."ruleVersionId" <> OLD."ruleVersionId" OR NEW."year" <> OLD."year" OR NEW."month" <> OLD."month" THEN
      RAISE EXCEPTION 'Periode verrouillee : regles et mois immuables';
    END IF;
    IF NEW."status" IN ('DRAFT','CALCULATING','NEEDS_REVIEW','SUBMITTED','REJECTED') THEN
      RAISE EXCEPTION 'Periode verrouillee : retour en arriere interdit';
    END IF;
  END IF;
  IF OLD."status" = 'CLOSED' AND NEW."status" <> 'CLOSED' THEN
    RAISE EXCEPTION 'Periode cloturee : definitive';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER periods_frozen BEFORE UPDATE ON "payroll_periods" FOR EACH ROW EXECUTE FUNCTION averi_period_frozen();

-- ========== Les décisions d'approbation sont définitives (append-only) ==========
CREATE TRIGGER approvals_append_only BEFORE UPDATE OR DELETE ON "payroll_approvals" FOR EACH ROW EXECUTE FUNCTION averi_forbid_change();
