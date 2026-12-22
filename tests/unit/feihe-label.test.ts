import test from "node:test";
import assert from "node:assert/strict";
import { FORMULA_LABEL_TEMPLATES, completeFormulaLabel, hasMissingFormulaLabel } from "@/lib/nutrition/presets";
import { findMatchingFormulaPreset, fromGrowDeskFormulaProduct, toGrowDeskFormulaCreatePayload } from "@/lib/growdesk/nutrition-compat";
import { getFormulaNutrientsForAmount } from "@/lib/nutrition/engine";

for (const stage of [1, 2, 3]) {
  test(`卓睿 ${stage} 段必须按罐身填写，不能沿用普通星飞帆或默认营养`, () => {
    const template = FORMULA_LABEL_TEMPLATES.find(t => t.name === `飞鹤星飞帆卓睿 ${stage}段`)!;
    assert.equal(template.stage, stage);
    assert.equal(findMatchingFormulaPreset(template.brand, template.name), undefined);
    assert.ok(hasMissingFormulaLabel(template));
    for (const invalid of ["", "0", "-1", "Infinity", "NaN", "1e4"]) {
      assert.equal(completeFormulaLabel(template, invalid, "27"), null);
      assert.equal(completeFormulaLabel(template, "3.9", invalid), null);
    }
    // Synthetic fixtures only.
    const product = completeFormulaLabel(template, "3.9", "27")!;
    assert.equal(hasMissingFormulaLabel(product), false);
    const payload = toGrowDeskFormulaCreatePayload(product);
    const wire = { name: template.name, brand: template.brand, stage: String(stage), scoopGrams: "3.9", waterMlPerScoop: "27" };
    assert.deepEqual(payload, wire);
    for (const customNutrients of [undefined, {}]) {
      const restored = fromGrowDeskFormulaProduct({
        ...wire, id: "test_formula", familyId: "test_family", isArchived: false, createdAt: "", updatedAt: "",
      }, { customNutrients });
      assert.equal(restored.reconstitutionRatio, product.reconstitutionRatio);
      assert.deepEqual(restored.nutrients, {});
      assert.deepEqual(getFormulaNutrientsForAmount(100, restored), {});
    }
  });
}
