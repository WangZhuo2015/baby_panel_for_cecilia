import assert from "node:assert/strict";
import test from "node:test";
import { evaluateMedicationSafety, MEDICATION_CATALOG, type MedicationDose } from "../../lib/medication-safety";

const hour = 3600000;
const start = Date.parse("2026-01-02T00:00:00Z");
function dose(offset = 0, changes: Partial<MedicationDose> = {}): MedicationDose {
  return { medicineName: MEDICATION_CATALOG[0].name, doseAmount: 2, doseUnit: "mL",
    administeredAt: new Date(start + offset * hour), weightKg: 12, ...changes };
}
const alerts = (input: MedicationDose, history: MedicationDose[] = []) =>
  evaluateMedicationSafety(input, history).warnings.join("\n");

test("distinct ibuprofen liquids retain their own concentrations and label caps", () => {
  assert.equal(alerts(dose()), "");
  assert.match(alerts(dose(0, { medicineName: MEDICATION_CATALOG[1].name })), /说明书对应体重档/);
  assert.match(alerts(dose(0, { medicineName: "美林" })), /毫克数无法确定/);
  assert.match(alerts(dose(0, { weightKg: undefined })), /缺少.*体重/);
});
test("same ingredient intervals cross brands and midnight, including a later record on backfill", () => {
  for (const offset of [-5.99, 5.99]) {
    assert.match(alerts(dose(), [dose(offset, { medicineName: "Advil", doseUnit: "mg" })]), /相隔不足/);
  }
  assert.equal(alerts(dose(), [dose(-6)]), "");
  assert.match(alerts(dose(), [dose(-6, { medicineName: "美林" })]), /累计量可能被低估/);
});
test("rolling windows do not count 24h twice or combine disjoint windows", () => {
  assert.equal(alerts(dose(), [-24, -18, -12, -6, 6, 12, 18, 24].map(t => dose(t))), "");
  assert.match(alerts(dose(), [-10, -5, 5, 10].map(t => dose(t))), /最多有 5 次/);
});
test("compound ingredients remain unknown and absolute overdose is flagged without weight", () => {
  const tylenol = dose(0, { medicineName: "扑热息痛", doseUnit: "mg", doseAmount: 2001, weightKg: undefined });
  assert.match(alerts(tylenol), /2000 mg/);
  assert.match(alerts(tylenol, [dose(-1, { medicineName: "小儿氨酚黄那敏颗粒" })]), /累计量可能被低估/);
  assert.match(alerts(dose(0, { medicineName: "布洛芬", doseUnit: "g", doseAmount: Number.MAX_VALUE })), /毫克数无法确定/);
  const unsupported = evaluateMedicationSafety(dose(0, { medicineName: "口服补液盐Ⅲ" }), []);
  assert.match(unsupported.limitations.join(" "), /未提供自动剂量核对/);
});
