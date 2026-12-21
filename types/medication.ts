export const MEDICATION_FIELD_LIMITS = {
  medicineName: 120,
  doseUnit: 20,
  notes: 1000,
  clientId: 64,
} as const;

export interface MedicationRecord {
  id: string;
  babyId: string;
  medicineName: string;
  doseAmount: number;
  doseUnit: string;
  administeredAt: string;
  notes: string | null;
  recordedById: string;
  source: string;
  sourceAgent: string | null;
  version: string;
  createdAt: string;
  updatedAt: string;
}
