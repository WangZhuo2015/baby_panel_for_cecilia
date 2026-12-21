import { useState } from "react";
import { completeFormulaLabel, type FORMULA_LABEL_TEMPLATES } from "@/lib/nutrition/presets";

export function FormulaLabelCard({ template, added, onAdd }: {
  template: typeof FORMULA_LABEL_TEMPLATES[number];
  added: boolean;
  onAdd: (product: NonNullable<ReturnType<typeof completeFormulaLabel>>) => Promise<void>;
}) {
  const [grams, setGrams] = useState("");
  const [water, setWater] = useState("");
  const [saving, setSaving] = useState(false);
  const product = completeFormulaLabel(template, grams, water);
  return (
    <div className="rounded-2xl border border-divider p-3 text-xs text-text-primary">
      <div className="flex items-center justify-between gap-2">
        <strong>{template.name}</strong>
        <button type="button" className="rounded-xl bg-primary px-3 py-1.5 text-white disabled:opacity-50"
          disabled={added || saving || !product}
          onClick={async () => {
            if (!product || saving || added) return;
            setSaving(true);
            try { await onAdd(product); } finally { setSaving(false); }
          }}>
          {added ? "已添加" : saving ? "添加中…" : "添加"}
        </button>
      </div>
      {!added && <>
        <p className="my-2 text-text-secondary">请按本罐说明填写。未录入营养成分，不计入营养摄入统计。</p>
        <div className="grid grid-cols-2 gap-2">
          <label>每平勺克重 (g)
            <input className="mt-1 w-full rounded-lg border border-divider bg-transparent p-2"
              inputMode="decimal" value={grams} onChange={(e) => setGrams(e.target.value)} />
          </label>
          <label>每勺加水量 (ml)
            <input className="mt-1 w-full rounded-lg border border-divider bg-transparent p-2"
              inputMode="decimal" value={water} onChange={(e) => setWater(e.target.value)} />
          </label>
        </div>
      </>}
    </div>
  );
}
