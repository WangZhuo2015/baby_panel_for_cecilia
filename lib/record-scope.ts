type Scope = {
  user?: { id: string } | null;
  family?: { id: string } | null;
  baby?: { id: string; familyId?: string } | null;
  selectedBabyId?: string | null;
};

export function recordScopeKey({ user, family, baby, selectedBabyId }: Scope): string {
  if (!user?.id || !family?.id || !baby?.id || (baby.familyId && baby.familyId !== family.id)
      || (selectedBabyId && selectedBabyId !== baby.id)) return "";
  return JSON.stringify([user.id, family.id, baby.id]);
}

export function clearNursingTimer(scope: string, type: string) {
  if (!scope || (type !== "mixed" && type !== "breast")) return;
  try { localStorage.removeItem("baby_active_nursing_timer:" + scope); } catch {}
}

export function feedingNoteFields(notes = "") {
  const tag = /(?:^|\s)\(已补充维生素D\)$|^已补充维生素D$/;
  return { tookVitaminD: tag.test(notes.trim()), notes: notes.trim().replace(tag, "").trim() };
}
