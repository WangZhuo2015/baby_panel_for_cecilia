import { canManageModelSettings } from "@/lib/llm-access";
import { useBabyStore } from "@/stores/useBabyStore";

export function selectSettingsUsername(state: { user: { username: string } | null; authLoading: boolean }) {
  return state.authLoading ? undefined : state.user?.username;
}

export function useModelSettingsAccess() {
  return canManageModelSettings(useBabyStore(selectSettingsUsername));
}
