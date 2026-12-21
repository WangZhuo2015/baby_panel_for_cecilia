CREATE TABLE "MedicationRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "babyId" TEXT NOT NULL,
    "medicineName" TEXT NOT NULL,
    "doseAmount" REAL NOT NULL,
    "doseUnit" TEXT NOT NULL,
    "administeredAt" DATETIME NOT NULL,
    "notes" TEXT,
    "recordedById" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceAgent" TEXT,
    "clientId" TEXT,
    "clientHash" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MedicationRecord_babyId_fkey" FOREIGN KEY ("babyId") REFERENCES "Baby" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "MedicationRecord_babyId_administeredAt_id_idx" ON "MedicationRecord"("babyId", "administeredAt", "id");
CREATE UNIQUE INDEX "MedicationRecord_babyId_clientId_key" ON "MedicationRecord"("babyId", "clientId");
