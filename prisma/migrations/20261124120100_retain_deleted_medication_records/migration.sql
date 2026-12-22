ALTER TABLE "MedicationRecord" ADD COLUMN "deletedAt" DATETIME;

DROP INDEX "MedicationRecord_babyId_administeredAt_id_idx";
CREATE INDEX "MedicationRecord_babyId_deletedAt_administeredAt_id_idx" ON "MedicationRecord"("babyId", "deletedAt", "administeredAt", "id");
