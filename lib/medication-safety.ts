import catalog from "@/data/medication-catalog.json";

export const MEDICATION_CATALOG = catalog;
export interface MedicationDose {
  medicineName: string;
  doseAmount: number;
  doseUnit: string;
  administeredAt: string | Date;
  weightKg?: number;
}
export interface MedicationSafetyResult {
  warnings: string[];
  limitations: string[];
}

type Product = typeof catalog[number];
export const MEDICATION_WINDOW_MS = 24 * 60 * 60 * 1000;
const rules = catalog.filter((p, i) => p.maxCount && catalog.findIndex(item => item.ingredient === p.ingredient) === i);
const normalize = (s: string) => s.trim().toLowerCase();
const matches = (name: string, p: Product) => p.aliases.some(alias => normalize(name).includes(alias));
const formulation = (name: string) => catalog.find(p => normalize(p.name) === normalize(name));
const compound = (name: string) => /复方|氨酚|布洛伪麻|cold|flu|泰诺(?!林)/i.test(name) || rules.filter(p => matches(name, p)).length > 1;

function milligrams(dose: MedicationDose, rule: Product): number | null {
  if (compound(dose.medicineName)) return null;
  const unit = normalize(dose.doseUnit);
  if (unit === "mg" || unit === "毫克") return dose.doseAmount;
  if (unit === "g" || unit === "克") {
    const mg = dose.doseAmount * 1000;
    return Number.isFinite(mg) ? mg : null;
  }
  const product = formulation(dose.medicineName);
  if ((unit === "ml" || unit === "毫升") && product?.ingredient === rule.ingredient && product.mgPerMl) {
    const mg = dose.doseAmount * product.mgPerMl;
    return Number.isFinite(mg) ? mg : null;
  }
  return null;
}

// Check every 24-hour window containing this dose, including later events on a backdated edit.
function rollingMaximum(entries: { time: number; mg: number }[], at: number) {
  entries.sort((a, b) => a.time - b.time);
  let left = 0, sum = 0, maxCount = 0, maxMg = 0;
  for (const [right, entry] of entries.entries()) {
    sum += entry.mg;
    while (entry.time - entries[left].time >= MEDICATION_WINDOW_MS) sum -= entries[left++].mg;
    if (entry.time >= at && entry.time - at < MEDICATION_WINDOW_MS) {
      maxCount = Math.max(maxCount, right - left + 1);
      maxMg = Math.max(maxMg, sum);
    }
  }
  return { maxCount, maxMg };
}

export function evaluateMedicationSafety(input: MedicationDose, history: readonly MedicationDose[]): MedicationSafetyResult {
  const warnings: string[] = [];
  const limitations: string[] = [];
  const at = new Date(input.administeredAt).getTime();
  const product = formulation(input.medicineName);
  const weight = input.weightKg;
  const checked = rules.filter(p => matches(input.medicineName, p));
  if (!checked.length) return { warnings, limitations: ["该药暂未提供自动剂量核对。请核对药盒、医嘱和其他照护者的给药记录。"] };

  for (const rule of checked) {
    const { ingredient } = rule;
    const mg = milligrams(input, rule);
    if (!product) limitations.push(`尚未匹配${ingredient}的具体制剂说明书；请逐项核对药盒浓度、年龄和用量。`);
    if (mg === null) warnings.push(`${ingredient}的有效成分毫克数无法确定。请核对制剂、浓度及单位，复方药需逐项核对成分。`);
    if (!(weight && Number.isFinite(weight) && weight > 0)) {
      warnings.push(`缺少已核实的当次体重，无法检查${ingredient}单次和累计剂量。`);
    } else {
      if (mg !== null && mg > weight * rule.maxSingleMgKg! + 1e-8) warnings.push(`${ingredient}超过单次体重筛查上限（${rule.maxSingleMgKg} mg/kg）。`);
      if (product?.mgPerMl) {
        const band = product.weightBands.find(([min, max]) => weight >= min && weight <= max);
        if (!band) warnings.push(`该体重未落在此规格说明书的儿童体重档内，请与医生或药师核对。`);
        else if (mg !== null && mg > band[2] * product.mgPerMl + 1e-8) warnings.push("超过该制剂说明书对应体重档的单次用量。");
      }
    }
    const nearby = history.filter(h => matches(h.medicineName, rule) && Math.abs(new Date(h.administeredAt).getTime() - at) < MEDICATION_WINDOW_MS);
    if (nearby.some(h => Math.abs(new Date(h.administeredAt).getTime() - at) < rule.minHours! * 3600000)) warnings.push(`与另一笔${ingredient}记录相隔不足 ${rule.minHours} 小时，请核对是否重复给药。`);
    if (nearby.some(h => milligrams(h, rule) === null)) warnings.push(`附近有${ingredient}记录的有效成分量不明，24 小时累计量可能被低估。`);
    const totals = rollingMaximum([...nearby, input].map(h => ({ time: new Date(h.administeredAt).getTime(), mg: milligrams(h, rule) ?? 0 })), at);
    if (totals.maxCount > rule.maxCount!) warnings.push(`计入本次后，滚动 24 小时内${ingredient}最多有 ${totals.maxCount} 次，超过 ${rule.maxCount} 次。`);
    if (rule.maxDailyMg && totals.maxMg > rule.maxDailyMg + 1e-8) warnings.push(`${ingredient}在滚动 24 小时内超过儿童累计量警戒线（${rule.maxDailyMg} mg）。`);
    if (weight && totals.maxMg > weight * rule.maxDailyMgKg! + 1e-8) warnings.push(`${ingredient}在滚动 24 小时内超过本面板的累计量警戒线（${rule.maxDailyMgKg} mg/kg）。`);
  }
  if (warnings.length) limitations.push("若已经服药且怀疑超量，请携药品包装立即就医，不要等待症状出现。");
  limitations.push("仅核对已录入且可识别的成分。请另核对年龄、过敏、基础病、未登记的药物，以及瓶身说明书或医嘱中更严格的要求。");
  return { warnings, limitations };
}
