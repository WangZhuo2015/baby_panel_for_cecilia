"use client";
import type { User, Family, FamilyMember, Baby, BabyMember, BabyMemberRole } from "@/types";
import { isFresh, markFetched, invalidateCache, dedup, GROWDESK_EXTENDED_REPRESENTATION_HEADERS } from "./helpers";
import { request, isAuthError } from "./helpers";

const SELECTED_BABY_KEY = "baby-panel:selected-baby:";
const SELECTED_FAMILY_KEY = "baby-panel:selected-family:";
type IdentityPayload = {
  user?: User | null;
  family?: Family | null;
  baby?: Baby | null;
  families?: Family[] | null;
  babies?: Baby[] | null;
};

export interface AuthSlice {
  user: User | null;
  family: Family | null;
  families: Family[];
  babies: Baby[];
  selectedBabyId: string | null;
  familyMembers: FamilyMember[];
  familyManagementSupported: boolean;
  babyMembers: BabyMember[];
  babyMembersSupported: boolean;
  authLoading: boolean;
  fetchUser: (force?: boolean) => Promise<User | null>;
  login: (data: { username: string; password: string }) => Promise<void>;
  register: (data: { username: string; password: string; displayName?: string; inviteCode?: string; relation?: string }) => Promise<void>;
  logout: () => Promise<void>;
  selectFamily: (familyId: string) => Promise<void>;
  createFamily: (name: string) => Promise<void>;
  renameFamily: (name: string) => Promise<void>;
  updateFamilyMember: (userId: string, role: "admin" | "member") => Promise<void>;
  removeFamilyMember: (userId: string) => Promise<void>;
  leaveFamily: () => Promise<void>;
  joinFamily: (inviteCode: string, relation?: string) => Promise<{ message?: string }>;
  fetchFamilyMembers: () => Promise<void>;
  fetchBabyMembers: (babyId: string) => Promise<void>;
  grantBabyMember: (babyId: string, userId: string, role?: BabyMemberRole) => Promise<void>;
  revokeBabyMember: (babyId: string, userId: string) => Promise<void>;
  selectBaby: (babyId: string) => Promise<void>;
  createFamilyInvite: (expiresInDays?: number) => Promise<{ inviteCode: string; expiresAt: string }>;
}

function mapBaby(value: unknown): Baby | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || typeof raw.birthDate !== "string") return null;
  const rawGender = raw.gender;
  const gender = rawGender === "male" || rawGender === "boy"
    ? "male"
    : rawGender === "female" || rawGender === "girl"
      ? "female"
      : "unknown";
  const nickname = typeof raw.nickname === "string"
    ? raw.nickname
    : typeof raw.name === "string"
      ? raw.name
      : "";
  if (!nickname) return null;
  return {
    id: raw.id,
    familyId: typeof raw.familyId === "string" ? raw.familyId : undefined,
    nickname,
    gender,
    birthDate: raw.birthDate,
    avatarUrl: typeof raw.avatarUrl === "string" ? raw.avatarUrl : raw.avatarUrl === null ? null : undefined,
    gestationalAge: typeof raw.gestationalAge === "number" ? raw.gestationalAge : null,
    gestationalDays: typeof raw.gestationalDays === "number" ? raw.gestationalDays : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
  };
}

function mapFamily(value: unknown): Family | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  const babies = Array.isArray(raw.babies)
    ? raw.babies.map(mapBaby).filter((baby): baby is Baby => Boolean(baby))
    : undefined;
  return {
    id: raw.id,
    name: raw.name,
    inviteCode: typeof raw.inviteCode === "string" ? raw.inviteCode : undefined,
    inviteExpiresAt: typeof raw.inviteExpiresAt === "string" ? raw.inviteExpiresAt : undefined,
    role: typeof raw.role === "string" ? raw.role : undefined,
    timeZone: typeof raw.timeZone === "string" ? raw.timeZone : undefined,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
    babies,
  };
}

function readSelection(key: string, userId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = localStorage.getItem(key + userId);
    return value && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}
export function persistSelection(userId: string | undefined, familyId: string | null, babyId: string | null): void {
  if (typeof window === "undefined" || !userId) return;
  try {
    if (familyId) localStorage.setItem(SELECTED_FAMILY_KEY + userId, familyId);
    else localStorage.removeItem(SELECTED_FAMILY_KEY + userId);
    if (babyId) localStorage.setItem(SELECTED_BABY_KEY + userId, babyId);
    else localStorage.removeItem(SELECTED_BABY_KEY + userId);
  } catch {}
}

export function clearScopedData(set: any): void {
  set({
    baby: null,
    feedingRecords: [],
    sleepRecords: [],
    diaperRecords: [],
    foodLogRecords: [],
    growthMeasurements: [],
    dailySummary: null,
    aiDailySummary: null,
    aiDailySummaryLoading: false,
    aiDailySummaryError: null,
    timeline: [],
    weather: null,
    foodItems: [],
    feedingGuidelines: [],
    foodPlans: [],
    books: [],
    vaccines: [],
    vaccineData: null,
    milestones: [],
    warningSigns: [],
    activities: [],
    aiTips: [],
    aiTipsModel: null,
    aiError: null,
    medicalReports: [],
    babyMembers: [],
    babyMembersSupported: false,
  });
}

function normalizedIdentity(data: IdentityPayload, preferredFamilyId?: string) {
  const rawFamilies = Array.isArray(data.families)
    ? data.families
    : data.family
      ? [data.family]
      : [];
  const families = rawFamilies.map(mapFamily).filter((family): family is Family => Boolean(family));
  const seen = new Set<string>();
  const babies: Baby[] = [];
  const addBaby = (value: unknown, fallbackFamilyId?: string) => {
    const baby = mapBaby(value);
    if (!baby || seen.has(baby.id)) return;
    if (!baby.familyId && fallbackFamilyId) baby.familyId = fallbackFamilyId;
    seen.add(baby.id);
    babies.push(baby);
  };
  for (const family of families) {
    for (const baby of family.babies ?? []) addBaby(baby, family.id);
  }
  for (const baby of Array.isArray(data.babies) ? data.babies : []) addBaby(baby);
  addBaby(data.baby, typeof data.family?.id === "string" ? data.family.id : undefined);

  const familiesWithBabies = families.map(family => ({
    ...family,
    babies: babies.filter(baby => baby.familyId === family.id),
  }));
  // Persisted ids only choose among the families and babies returned by the session.
  const storedFamily = data.user?.id ? readSelection(SELECTED_FAMILY_KEY, data.user.id) : null;
  const storedBaby = data.user?.id ? readSelection(SELECTED_BABY_KEY, data.user.id) : null;
  const preferred = familiesWithBabies.find(item => item.id === (preferredFamilyId ?? storedFamily));
  const candidate = babies.find(item => item.id === storedBaby) ?? babies.find(item => item.id === data.baby?.id);
  const selectedFamily = preferred
    ?? familiesWithBabies.find(item => item.id === candidate?.familyId)
    ?? familiesWithBabies.find(item => item.id === data.family?.id)
    ?? familiesWithBabies[0] ?? null;
  const selectedBaby = preferred
    ? preferred.babies.find(item => item.id === candidate?.id) ?? preferred.babies[0] ?? null
    : candidate ?? selectedFamily?.babies[0] ?? null;

  return {
    user: data.user ?? null,
    family: selectedFamily,
    families: familiesWithBabies,
    babies,
    baby: selectedBaby,
    selectedBabyId: selectedBaby?.id ?? null,
  };
}

function applyIdentity(set: any, get: any, data: IdentityPayload, preferredFamilyId?: string): void {
  const next = normalizedIdentity(data, preferredFamilyId);
  const current = get();
  const userChanged = current.user?.id !== next.user?.id;
  const babyChanged = current.baby?.id !== next.baby?.id;
  const familyChanged = current.family?.id !== next.family?.id;
  if (userChanged || babyChanged || familyChanged) {
    invalidateCache();
    clearScopedData(set);
  }
  set({
    user: next.user,
    familyManagementSupported: !!next.user && Array.isArray(data.families),
    authLoading: false,
    family: next.family,
    families: next.families,
    babies: next.babies,
    baby: next.baby,
    selectedBabyId: next.selectedBabyId,
    familyMembers: userChanged || familyChanged ? [] : current.familyMembers,
    babyMembers: userChanged || babyChanged || familyChanged ? [] : current.babyMembers,
    babyMembersSupported: userChanged || babyChanged || familyChanged ? false : current.babyMembersSupported,
  });
  // Legacy login hydrates only one family. Wait for the complete list before
  // replacing a saved choice for another family.
  if (Array.isArray(data.families)) persistSelection(next.user?.id, next.family?.id ?? null, next.selectedBabyId);
}

function identityRequest(data: unknown): IdentityPayload {
  return data && typeof data === "object" ? data as IdentityPayload : {};
}

export const createAuthSlice = (set: any, get: any): AuthSlice => {
  // A pending /me must not supersede a later login, logout or explicit selection.
  let generation = 0;
  let selection = 0;
  let membersRead = 0;
  let babyMembersRead = 0;

  function currentFamilyId(): string {
    const familyId = get().family?.id;
    if (!get().user?.id || !familyId) throw new Error("请先选择家庭");
    return familyId;
  }

  async function changeMember(userId: string, role: "admin" | "member" | null) {
    if (!userId || (role !== null && role !== "admin" && role !== "member")) throw new Error("家庭成员或角色无效");
    const familyId = currentFamilyId();
    const actor = get().user.id;
    const started = generation;
    const result = await request<{ success: boolean }>("/api/family/members", {
      method: role ? "PATCH" : "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ familyId, userId, role: role ?? undefined }),
    });
    if (!result.success) throw new Error("未能更新家庭成员");
    if (actor !== get().user?.id) return;
    if (started !== generation && (role || userId !== actor)) return;
    generation++;
    invalidateCache("user");
    if (!role && userId === actor) {
      const families = get().families.filter((item: Family) => item.id !== familyId);
      const remaining = families.find((item: Family) => item.id === get().family?.id) ?? families[0];
      applyIdentity(set, get, { user: get().user, families }, remaining?.id);
      return;
    }
    if (get().family?.id !== familyId) return;
    const members = get().familyMembers as FamilyMember[];
    set({
      familyMembers: role
        ? members.map(item => item.userId === userId ? { ...item, role } : item)
        : members.filter(item => item.userId !== userId),
    });
    if (!role) {
      babyMembersRead++;
      set({ babyMembers: get().babyMembers.filter((item: BabyMember) => item.userId !== userId) });
    }
    await get().fetchFamilyMembers();
  }

  return {
  user: null,
  family: null,
  families: [],
  babies: [],
  selectedBabyId: null,
  familyMembers: [],
  familyManagementSupported: false,
  babyMembers: [],
  babyMembersSupported: false,
  authLoading: true,

  fetchUser: async (force = false) => {
    if (force) invalidateCache("user");
    if (isFresh("user")) {
      set({ authLoading: false });
      return get().user;
    }
    const started = generation;
    const user = get().user;
    const stale = () => started !== generation || get().user !== user;
    return dedup(`user:${started}`, async (current) => {
      try {
        const res = await fetch("/api/auth/me", { headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS });
        if (!current() || stale()) return;
        if (!res.ok) {
          if (res.status >= 500) {
            // A backend outage is not evidence that the existing session expired.
            set({ authLoading: false });
            return;
          }
          applyIdentity(set, get, { user: null, family: null, baby: null, families: [], babies: [] });
          set({ authLoading: false });
          markFetched("user");
          return;
        }
        const data = await res.json();
        if (!current() || stale()) return;
        const identity = identityRequest(data);
        const activeFamily = get().familyManagementSupported && identity.user?.id === user?.id
          ? get().family?.id : undefined;
        applyIdentity(set, get, identity, activeFamily);
        set({ authLoading: false });
        markFetched("user");
      } catch {
        if (!current() || stale()) return;
        // A snapshot is safe only when it belongs to the user already in memory and is within TTL (7 days).
        // On a cold start or when offline, never restore unverified or other accounts' data.
        const currentUser = get().user;
        let restored = false;
        if (typeof navigator !== "undefined" && !navigator.onLine && currentUser?.id) {
          try {
            const raw = localStorage.getItem(`baby-panel-snapshot-v2:${currentUser.id}`);
            if (raw) {
              const snap = JSON.parse(raw);
              const isFresh = snap?.savedAt && (Date.now() - snap.savedAt < 7 * 24 * 60 * 60 * 1000);
              if (isFresh && snap?.userId === currentUser.id && snap.user?.id === currentUser.id &&
                  snap.family?.id === get().family?.id && snap.baby?.id === get().baby?.id) {
                applyIdentity(set, get, {
                  user: snap.user,
                  family: snap.family,
                  baby: snap.baby,
                  families: get().familyManagementSupported ? get().families : undefined,
                  babies: snap.baby ? [snap.baby] : [],
                });
                restored = true;
              }
            }
          } catch {}
        }
        if (!restored && !currentUser) applyIdentity(set, get, { user: null, family: null, baby: null, families: [], babies: [] });
        set({ authLoading: false });
        markFetched("user");
      }
    }).then(() => get().user);
  },

  login: async (credentials) => {
    const data = await request<IdentityPayload>("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    });
    generation++;
    applyIdentity(set, get, identityRequest(data));
    // The legacy login response has only the selected family. Hydrate all
    // authorized babies after its BFF cookie has reached the browser.
    if (!Array.isArray(data.families)) {
      invalidateCache("user");
      await get().fetchUser();
    }
  },

  register: async (registerData) => {
    const data = await request<IdentityPayload>("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(registerData),
    });
    generation++;
    applyIdentity(set, get, identityRequest(data), data.family?.id);
  },

  logout: async () => {
    // Keep the UI session when revocation fails so the user can retry logout.
    await request("/api/auth/logout", { method: "POST" });
    generation++;
    invalidateCache();
    const userId = get().user?.id;
    persistSelection(userId, null, null);
    clearScopedData(set);
    set({
      user: null,
      family: null,
      families: [],
      babies: [],
      selectedBabyId: null,
      familyMembers: [],
      familyManagementSupported: false,
      authLoading: false,
    });
    if (userId) {
      try { localStorage.removeItem(`baby-panel-snapshot-v2:${userId}`); } catch {}
    }
    try { localStorage.removeItem("baby-panel-snapshot-v1"); } catch {}
  },

  selectFamily: async (familyId) => {
    if (!familyId || !get().families.some((item: Family) => item.id === familyId)) throw new Error("请选择已加入的家庭");
    const userId = get().user?.id;
    const started = generation;
    const attempt = ++selection;
    const data = await request<IdentityPayload>("/api/auth/me", { headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS });
    if (started !== generation || attempt !== selection || userId !== get().user?.id) return;
    if (!userId || data.user?.id !== userId || !Array.isArray(data.families)) throw new Error("请重新登录后再试");
    generation++;
    applyIdentity(set, get, data, familyId);
    if (get().family?.id !== familyId) throw new Error("已无法访问该家庭，家庭列表已更新");
  },

  createFamily: async (name) => {
    const userId = get().user?.id;
    const started = generation;
    if (!userId) throw new Error("请先登录");
    if (!name.trim()) throw new Error("请输入家庭名称");
    const data = await request<{ family: Family }>("/api/family", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    if (started !== generation || userId !== get().user?.id) return;
    const family = mapFamily(data.family);
    if (!family?.id) throw new Error("家庭创建响应无效");
    generation++;
    const others = get().families.filter((item: Family) => item.id !== family.id);
    applyIdentity(set, get, { user: get().user, families: [...others, family], babies: get().babies }, family.id);
  },

  renameFamily: async (name) => {
    const familyId = currentFamilyId();
    const started = generation;
    const userId = get().user.id;
    if (!name.trim()) throw new Error("请输入家庭名称");
    const data = await request<{ family: Family }>("/api/family", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ familyId, name: name.trim() }),
    });
    if (started !== generation || userId !== get().user?.id || familyId !== get().family?.id) return;
    const updated = mapFamily(data.family);
    if (updated?.id !== familyId) throw new Error("家庭名称响应无效");
    generation++;
    invalidateCache("user");
    const family = { ...get().family, name: updated.name, updatedAt: updated.updatedAt };
    set({ family, families: get().families.map((item: Family) => item.id === familyId ? family : item) });
  },

  updateFamilyMember: (userId, role) => changeMember(userId, role),
  removeFamilyMember: (userId) => changeMember(userId, null),
  leaveFamily: () => changeMember(get().user?.id, null),

  joinFamily: async (inviteCode: string, relation?: string) => {
    const started = generation;
    const userId = get().user?.id;
    const data = await request<IdentityPayload & { message?: string }>("/api/family/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ inviteCode, relation }),
    });
    // Joining changes membership, not the authenticated account. The join
    // response intentionally contains no user field.
    if (started !== generation || get().user?.id !== userId) return {};
    generation++;
    applyIdentity(set, get, { ...identityRequest(data), user: get().user }, data.family?.id);
    await get().fetchFamilyMembers();
    return { message: data.message };
  },

  fetchFamilyMembers: async () => {
    const attempt = ++membersRead;
    const started = generation;
    const familyId = get().family?.id;
    const userId = get().user?.id;
    if (!familyId) {
      set({ familyMembers: [] });
      return;
    }
    try {
      const data = await request<{ family?: Family; members?: FamilyMember[] }>(
        `/api/family/members?familyId=${encodeURIComponent(familyId)}`,
        { headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS },
      );
      const returnedFamily = mapFamily(data.family);
      if (attempt !== membersRead || started !== generation || get().user?.id !== userId || get().family?.id !== familyId ||
        (returnedFamily && returnedFamily.id !== familyId)) return;
      const family = returnedFamily ? {
        ...get().family,
        name: returnedFamily.name,
        inviteCode: returnedFamily.inviteCode ?? get().family.inviteCode,
      } : get().family;
      set({
        family,
        families: get().families.map((item: Family) => item.id === familyId ? family : item),
        familyMembers: Array.isArray(data.members) ? data.members : [],
      });
    } catch (e) {
      if (attempt !== membersRead || started !== generation || get().user?.id !== userId || get().family?.id !== familyId) return;
      set({ familyMembers: [] });
      if (!isAuthError(e)) console.error("Failed to fetch family members:", e);
    }
  },

  fetchBabyMembers: async (babyId: string) => {
    const attempt = ++babyMembersRead;
    const selectedAtStart = get().selectedBabyId;
    const userAtStart = get().user?.id;
    const requestedBabyId = typeof babyId === "string" ? babyId.trim() : "";
    try {
      const data = await request<{ supported?: boolean; babyId?: string; members?: BabyMember[] }>(
        requestedBabyId
          ? `/api/baby/members?babyId=${encodeURIComponent(requestedBabyId)}`
          : "/api/baby/members",
      );
      // A slow response from a previous baby must never repopulate the current
      // baby’s permission panel.
      if (attempt !== babyMembersRead || get().user?.id !== userAtStart || get().selectedBabyId !== selectedAtStart) return;
      if (requestedBabyId && get().selectedBabyId !== requestedBabyId) return;
      if (requestedBabyId && data.babyId && data.babyId !== requestedBabyId) {
        throw new Error("宝宝成员响应无效");
      }
      set({
        babyMembersSupported: data.supported === true,
        babyMembers: data.supported === true && requestedBabyId && Array.isArray(data.members) ? data.members : [],
      });
    } catch (e) {
      if (!isAuthError(e)) console.error("Failed to fetch baby members:", e);
      if (attempt === babyMembersRead && get().user?.id === userAtStart && (!requestedBabyId || get().selectedBabyId === requestedBabyId)) {
        set({ babyMembers: [], babyMembersSupported: false });
      }
    }
  },

  grantBabyMember: async (babyId: string, userId: string, role: BabyMemberRole = "member") => {
    if (!babyId.trim() || !userId.trim()) throw new Error("宝宝和家庭成员不能为空");
    await request(`/api/baby/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ babyId: babyId.trim(), userId: userId.trim(), role }),
    });
    await get().fetchBabyMembers(babyId.trim());
  },

  revokeBabyMember: async (babyId: string, userId: string) => {
    if (!babyId.trim() || !userId.trim()) throw new Error("宝宝和家庭成员不能为空");
    await request(`/api/baby/members`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ babyId: babyId.trim(), userId: userId.trim() }),
    });
    invalidateCache("user");
    await get().fetchUser();
    if (get().selectedBabyId === babyId.trim()) await get().fetchBabyMembers(babyId.trim());
  },

  selectBaby: async (babyId: string) => {
    if (typeof babyId !== "string" || !babyId.trim()) throw new Error("请选择宝宝");
    const candidate = get().babies.find((baby: Baby) => baby.id === babyId);
    if (!candidate) throw new Error("无权访问该宝宝");
    const userId = get().user?.id;
    const attempt = ++selection;
    const started = generation;
    const verified = await request<Baby>(`/api/baby?babyId=${encodeURIComponent(babyId)}`, {
      headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
    });
    if (attempt !== selection || started !== generation || userId !== get().user?.id ||
      !get().babies.some((item: Baby) => item.id === babyId)) return;
    const selected = mapBaby(verified) ?? candidate;
    if (selected.id !== babyId) throw new Error("宝宝授权响应无效");
    const family = get().families.find((item: Family) => item.id === selected.familyId) ?? get().family;
    const previousFamilyId = get().family?.id;
    generation++;
    invalidateCache();
    clearScopedData(set);
    set({
      baby: selected,
      selectedBabyId: selected.id,
      family: family ?? null,
      familyMembers: family?.id !== previousFamilyId ? [] : get().familyMembers,
    });
    persistSelection(userId, family?.id ?? null, selected.id);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("baby:selected", { detail: { babyId: selected.id } }));
  },

  createFamilyInvite: async (expiresInDays = 7) => {
    const familyId = currentFamilyId();
    const started = generation;
    const userId = get().user.id;
    const data = await request<{ familyId: string; inviteCode: string; expiresAt: string }>("/api/family/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ familyId, expiresInDays }),
    });
    if (started !== generation || userId !== get().user?.id || familyId !== get().family?.id || data.familyId !== familyId) throw new Error("家庭已切换，请重新生成邀请码");
    if (!data.inviteCode || !data.expiresAt) throw new Error("邀请码响应无效");
    const family = get().family?.id === familyId ? { ...get().family, inviteCode: data.inviteCode, inviteExpiresAt: data.expiresAt } : get().family;
    const families = get().families.map((item: Family) => item.id === familyId ? { ...item, inviteCode: data.inviteCode, inviteExpiresAt: data.expiresAt } : item);
    set({ family, families });
    return { inviteCode: data.inviteCode, expiresAt: data.expiresAt };
  },
  };
};

// Backward compat for tests that import authSlice
export const authSlice = {} as any;
