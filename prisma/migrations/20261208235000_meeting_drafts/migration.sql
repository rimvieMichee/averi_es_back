-- ========== Brouillon privé du point hebdomadaire ==========
ALTER TABLE "meeting_participations" ADD COLUMN "draft" JSONB, ADD COLUMN "draftSavedAt" TIMESTAMP(3);
