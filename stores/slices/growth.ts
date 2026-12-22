"use client";
import { verifiedOutboxIdentity } from "./records";
import { selectView } from "./helpers";
import { recordWriteContext } from "@/lib/growdesk/record-write-context";
import { QueuedRecordError, enqueueOutbox, isRetryableSubmitError } from "@/lib/outbox";
import { isFresh, markFetched, invalidateCache, dedup, toQuery } from "./helpers";
import { request, isAuthError, GROWDESK_EXTENDED_REPRESENTATION_HEADERS } from "./helpers";
import { _fetchedAt } from "./helpers";
import type { GrowthMeasurement, MedicalReport, FoodItem, FeedingGuideline, FoodPlan, Book, Vaccine, VaccineStrategyGroup, VaccineScheduleEntry, ScheduleEngineRule, DevelopmentMilestone, DevelopmentWarningSign, ActivityRecommendation, WeatherData } from "@/types";

export interface GrowthSlice {
  growthMeasurements: GrowthMeasurement[];
  medicalReports: MedicalReport[];
  vaccineData: {
    national: Vaccine[];
    nonProgram: Vaccine[];
    provincial: Vaccine[];
    strategyGroups: VaccineStrategyGroup[];
    schedule: VaccineScheduleEntry[];
    engineRules: ScheduleEngineRule[];
    dataRelease: any | null;
  } | null;
  vaccines: any[];
  foodItems: FoodItem[];
  feedingGuidelines: FeedingGuideline[];
  foodPlans: FoodPlan[];
  books: Book[];
  milestones: DevelopmentMilestone[];
  warningSigns: DevelopmentWarningSign[];
  activities: ActivityRecommendation[];
  weather: WeatherData | null;
  /** Internal scope marker used to clear stale food-library rows on family switch. */
  foodItemsScopeFamilyId?: string;
  aiTips: string[];
  aiTipsModel: unknown;
  aiError: string | null;
  fetchGrowthMeasurements: (force?: boolean) => Promise<void>;
  fetchMedicalReports: (category?: string, force?: boolean) => Promise<void>;
  fetchFoodItems: (status?: string, force?: boolean) => Promise<void>;
  fetchFeedingGuidelines: (force?: boolean) => Promise<void>;
  fetchFoodPlans: (date?: string, force?: boolean) => Promise<void>;
  fetchBooks: (tab?: string, force?: boolean) => Promise<void>;
  fetchVaccines: (regionCode?: string, force?: boolean) => Promise<void>;
  fetchMilestones: (category?: string, month?: number, force?: boolean) => Promise<void>;
  fetchWarningSigns: (force?: boolean) => Promise<void>;
  fetchActivities: (force?: boolean) => Promise<void>;
  fetchWeather: (lat?: number, lon?: number, city?: string, force?: boolean) => Promise<void>;
  fetchAiTips: (force?: boolean) => Promise<void>;
  addGrowthMeasurement: (measurement: Partial<GrowthMeasurement>) => Promise<void>;
  updateGrowthMeasurement: (id: string, patch: Partial<GrowthMeasurement>) => Promise<void>;
  deleteGrowthMeasurement: (id: string) => Promise<void>;
  addMedicalReport: (report: Partial<MedicalReport> & { growthData?: any }) => Promise<MedicalReport>;
  deleteMedicalReport: (id: string) => Promise<void>;
  updateBook: (id: string, data: Partial<Book>) => Promise<void>;
}

export const createGrowthSlice = (set: any, get: any): GrowthSlice => ({
  growthMeasurements: [],
  medicalReports: [],
  vaccineData: null,
  vaccines: [],
  foodItems: [],
  foodItemsScopeFamilyId: undefined,
  feedingGuidelines: [],
  foodPlans: [],
  books: [],
  milestones: [],
  warningSigns: [],
  activities: [],
  weather: null,
  aiTips: [],
  aiTipsModel: null,
  aiError: null,

  fetchGrowthMeasurements: async (force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `growthMeasurements:${babyId || ''}`;
    selectView(key);
    if (!force && get().growthMeasurements.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ babyId });
        const data = await request<GrowthMeasurement[]>(`/api/growth${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (get().baby?.id === babyId) {
          set({ growthMeasurements: data || [] });
          markFetched(key);
        }
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch growth measurements:", e);
      }
    });
  },

  fetchMedicalReports: async (category?: string, force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `medicalReports:${babyId || ''}:${category || ''}`;
    selectView(key);
    if (!force && get().medicalReports.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ category: category && category !== "all" ? category : undefined, babyId });
        const data = await request<MedicalReport[]>(`/api/medical/reports${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (get().baby?.id !== babyId) return;
        set({ medicalReports: data || [] });
        markFetched(key);
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch medical reports:", e);
      }
    });
  },

  fetchFoodItems: async (status?: string, force?: boolean) => {
    const familyId = get().family?.id || undefined;
    // Do not fall back to whichever family the backend happens to enumerate
    // while identity is still loading. The family dependency will rerun this
    // fetch once the authenticated selection is available.
    if (!familyId) return;
    const key = `foodItems:${familyId || ''}:${status || ''}`;
    if (get().foodItemsScopeFamilyId !== undefined && get().foodItemsScopeFamilyId !== familyId) {
      set({ foodItems: [], foodItemsScopeFamilyId: undefined });
    }
    if (!force && get().foodItems.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async () => {
      try {
        const params = toQuery({ status, familyId });
        const data = await request<FoodItem[]>(`/api/food/items${params}`);
        // A family switch may happen while the request is in flight. Do not
        // let the previous family's response repopulate the current picker.
        if ((get().family?.id || undefined) !== familyId) return;
        set({ foodItems: data || [], foodItemsScopeFamilyId: familyId });
        markFetched(key);
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch food items:", e); }
    });
  },

  fetchFeedingGuidelines: async (force?: boolean) => {
    if (!force && get().feedingGuidelines.length > 0 && isFresh('feedingGuidelines')) return;
    if (force) invalidateCache('feedingGuidelines');
    return dedup('feedingGuidelines', async () => {
      try {
        const data = await request<FeedingGuideline[]>("/api/food/feeding-guidelines");
        set({ feedingGuidelines: data || [] });
        markFetched('feedingGuidelines');
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch feeding guidelines:", e); }
    });
  },

  fetchFoodPlans: async (date?: string, force?: boolean) => {
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `foodPlans:${babyId || ''}:${date || ''}`;
    selectView(key);
    if (!force && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const params = toQuery({ babyId, date });
        const data = await request<FoodPlan[]>(`/api/food/plans${params}`);
        if (!current()) return;
        if (get().baby?.id !== babyId) return;
        set({ foodPlans: data || [] });
        markFetched(key);
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch food plans:", e); }
    });
  },

  fetchBooks: async (tab?: string, force?: boolean) => {
    const familyId = get().family?.id;
    const userId = get().user?.id;
    if (!familyId || !userId) return;
    const key = `books:${userId}:${familyId}:${tab || ''}`;
    selectView(key);
    if (!force && get().books.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const params = toQuery({ tab, familyId });
        const data = await request<Book[]>(`/api/books${params}`);
        if (!current()) return;
        if (get().user?.id !== userId || get().family?.id !== familyId) return;
        set({ books: data || [] });
        markFetched(key);
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch books:", e); }
    });
  },

  fetchVaccines: async (regionCode?: string, force?: boolean) => {
    const key = `vaccines:${regionCode || ''}`;
    if (!force && get().vaccineData && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async () => {
      try {
        const params = regionCode ? `?regionCode=${regionCode}` : "";
        const data = await request<GrowthSlice["vaccineData"]>(`/api/vaccines${params}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        set({ vaccineData: data });
        markFetched(key);
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch vaccines:", e); }
    });
  },

  fetchMilestones: async (category?: string, month?: number, force?: boolean) => {
    const key = `milestones:${category || ''}:${month || ''}`;
    if (!force && get().milestones.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async () => {
      try {
        const sp = new URLSearchParams();
        if (category) sp.set("category", category);
        if (month) sp.set("month", String(month));
        const qs = sp.toString();
        const data = await request<{ milestones: DevelopmentMilestone[] }>(`/api/development/milestones${qs ? `?${qs}` : ""}`);
        set({ milestones: data?.milestones || [] });
        markFetched(key);
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch milestones:", e); }
    });
  },

  fetchWarningSigns: async (force?: boolean) => {
    if (!force && get().warningSigns.length > 0 && isFresh('warningSigns')) return;
    if (force) invalidateCache('warningSigns');
    return dedup('warningSigns', async () => {
      try {
        const data = await request<DevelopmentWarningSign[]>("/api/development/warning-signs");
        set({ warningSigns: Array.isArray(data) ? data : [] });
        markFetched('warningSigns');
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch warning signs:", e); }
    });
  },

  fetchActivities: async (force?: boolean) => {
    if (!force && get().activities.length > 0 && isFresh('activities')) return;
    if (force) invalidateCache('activities');
    return dedup('activities', async () => {
      try {
        const data = await request<ActivityRecommendation[]>("/api/development/activities");
        set({ activities: data || [] });
        markFetched('activities');
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch activities:", e); }
    });
  },

  fetchWeather: async (lat?: number, lon?: number, city?: string, force?: boolean) => {
    if (!force && get().weather && Date.now() - (_fetchedAt as any)['weather'] < 300_000) return;
    if (force) invalidateCache('weather');
    return dedup('weather', async () => {
      try {
        let finalLat = lat, finalLon = lon;
        if (finalLat === undefined && typeof window !== "undefined" && "geolocation" in navigator) {
          try {
            const pos = await new Promise<GeolocationPosition>((resolve, reject) => { navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 3000 }); });
            finalLat = pos.coords.latitude; finalLon = pos.coords.longitude;
          } catch {}
        }
        const sp = new URLSearchParams();
        if (finalLat !== undefined) sp.set("lat", String(finalLat));
        if (finalLon !== undefined) sp.set("lon", String(finalLon));
        if (city) sp.set("city", city);
        const qs = sp.toString();
        const data = await request<WeatherData>(`/api/weather${qs ? `?${qs}` : ""}`);
        set({ weather: data });
        markFetched('weather');
      } catch (e) { if (!isAuthError(e)) console.error("Failed to fetch weather:", e); }
    });
  },

  fetchAiTips: async (force?: boolean) => {
    const babyId = get().baby?.id;
    const userId = get().user?.id;
    if (!babyId || !userId) return;
    const key = `aiTips:${userId}:${babyId}`;
    const stale = () => get().user?.id !== userId || get().baby?.id !== babyId;
    selectView(key);
    if (!force && get().aiTips.length > 0 && !get().aiError && Date.now() - _fetchedAt[key] < 120_000) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        set({ aiError: null });
        const res = await fetch(`/api/ai/tips${toQuery({ babyId })}`);
        const data = await res.json();
        if (!current() || stale()) return;
        if (!res.ok) { set({ aiTips: [], aiError: data?.error || "AI 育儿建议服务暂时不可用" }); return; }
        set({ aiTips: Array.isArray(data) ? data : [], aiTipsModel: res.headers.get("X-LLM-Model") === null ? undefined : res.headers.get("X-LLM-Model") !== "none" ? { model: decodeURIComponent(res.headers.get("X-LLM-Model")!), provider: decodeURIComponent(res.headers.get("X-LLM-Provider") || "") } : null, aiError: null });
        markFetched(key);
      } catch (e: any) {
        if (!current() || stale()) return;
        if (!isAuthError(e)) console.error("Failed to fetch AI tips:", e);
        set({ aiTips: [], aiError: e?.message || "AI 育儿建议连接失败" });
      }
    });
  },

  addGrowthMeasurement: async (measurement) => {
    const clientId = crypto.randomUUID();
    const scope = get();
    const { babyId } = verifiedOutboxIdentity(get);
    const payload = { ...measurement, babyId, clientId };
    try {
      const newMeasurement = await request<GrowthMeasurement>("/api/growth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      invalidateCache("growthMeasurements");
      if (get().baby?.id !== babyId || get().user?.id !== scope.user?.id || get().family?.id !== scope.family?.id) return;
      if (!newMeasurement?.id || (newMeasurement.babyId && newMeasurement.babyId !== babyId)) throw new Error("生长记录回执无效");
      set((state: any) => ({ growthMeasurements: [newMeasurement, ...state.growthMeasurements.filter((row: GrowthMeasurement) => row.id !== newMeasurement.id)].sort((a: any,b:any)=> new Date(b.date).getTime()-new Date(a.date).getTime()) }));
    } catch (e) {
      if (isRetryableSubmitError(e)) {
        await enqueueOutbox({
          clientId,
          url: "/api/growth",
          body: payload as any,
          createdAt: Date.now(),
          userId: scope.user?.id,
          familyId: scope.family?.id,
          babyId,
        });
        throw new QueuedRecordError();
      }
      console.error("Failed to add growth measurement:", e); throw e;
    }
  },

  updateGrowthMeasurement: async (id: string, patch: Partial<GrowthMeasurement>) => {
    const state = get();
    const selectedBabyId = typeof state.selectedBabyId === "string" ? state.selectedBabyId.trim() : "";
    const babyId = typeof state.baby?.id === "string" ? state.baby.id.trim() : "";
    const familyId = typeof state.family?.id === "string" ? state.family.id.trim() : "";
    const userId = typeof state.user?.id === "string" ? state.user.id.trim() : "";
    if (!userId || !familyId || !babyId || (selectedBabyId && selectedBabyId !== babyId)) {
      throw new Error("宝宝或账号正在切换，请稍后重试");
    }
    if (state.baby?.familyId && state.baby.familyId !== familyId) {
      throw new Error("宝宝所属家庭正在切换，请稍后重试");
    }

    const existing = state.growthMeasurements.find((record: GrowthMeasurement) => record.id === id);
    if (!existing) throw new Error("未找到指定的生长记录，请刷新后重试");
    if (existing.babyId && existing.babyId !== babyId) {
      throw new Error("生长记录不属于当前宝宝");
    }
    if (existing.familyId && existing.familyId !== familyId) {
      throw new Error("生长记录不属于当前家庭");
    }
    const requestedBabyId = patch.babyId == null ? babyId : String(patch.babyId).trim();
    const requestedFamilyId = patch.familyId == null ? familyId : String(patch.familyId).trim();
    if (!requestedBabyId || requestedBabyId !== babyId) {
      throw new Error("生长记录不属于当前宝宝");
    }
    if (!requestedFamilyId || requestedFamilyId !== familyId) {
      throw new Error("生长记录不属于当前家庭");
    }
    // The caller must provide the version captured when editing began. Taking
    // the current cached row's version here could turn a stale form into an
    // update against a newer server record after a background refresh.
    const baseVersion = patch.baseVersion ?? patch.version;
    if (baseVersion === undefined || baseVersion === null || baseVersion === "") {
      throw new Error("请刷新记录后重试，缺少原记录版本");
    }
    const identity = { userId, familyId, babyId };
    const {
      id: _ignoredId,
      babyId: _ignoredBabyId,
      familyId: _ignoredFamilyId,
      version: _ignoredVersion,
      baseVersion: _ignoredBaseVersion,
      createdAt: _ignoredCreatedAt,
      updatedAt: _ignoredUpdatedAt,
      ...editablePatch
    } = patch;

    try {
      const updated = await request<GrowthMeasurement>("/api/growth", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...editablePatch,
          ...Object.fromEntries(["weightKg", "heightCm", "headCircumferenceCm"]
            .filter(key => Object.hasOwn(editablePatch, key) && editablePatch[key as keyof typeof editablePatch] === undefined)
            .map(key => [key, null])),
          id,
          babyId,
          baseVersion: String(baseVersion),
        }),
      });

      // A slow response from the previous baby/account must never enter the
      // newly selected scope. The server response is still allowed to fail the
      // request, but it cannot mutate the current store after a switch.
      const current = get();
      if (current.user?.id !== identity.userId
        || current.family?.id !== identity.familyId
        || current.baby?.id !== identity.babyId
        || (current.selectedBabyId && current.selectedBabyId !== identity.babyId)) return;
      if (!updated || updated.id !== id || (updated.babyId && updated.babyId !== identity.babyId)) {
        throw new Error("生长记录响应无效，请刷新后重试");
      }

      invalidateCache("growthMeasurements");
      set((currentState: any) => ({
        growthMeasurements: currentState.growthMeasurements
          .map((record: GrowthMeasurement) => record.id === id ? updated : record)
          .sort((a: GrowthMeasurement, b: GrowthMeasurement) => new Date(b.date).getTime() - new Date(a.date).getTime()),
      }));
    } catch (e) {
      // Preserve 401/403/409 and upstream validation messages for the page to
      // display; swallowing these would make an edit look successfully saved.
      console.error("Failed to update growth measurement:", e);
      throw e;
    }
  },

  deleteGrowthMeasurement: async (id: string) => {
    try {
      const context = recordWriteContext(get(), "growth", id);
      await request<{ success: boolean; id: string }>(`/api/growth${toQuery({ id, babyId: context.babyId, baseVersion: context.baseVersion === undefined ? undefined : String(context.baseVersion) })}`, { method: "DELETE" });
      invalidateCache("growthMeasurements");
      set((state: any) => ({
        growthMeasurements: state.growthMeasurements.filter((m: any) => m.id !== id),
      }));
    } catch (e) {
      console.error("Failed to delete growth measurement:", e);
      throw e;
    }
  },

  addMedicalReport: async (report) => {
    try {
      const babyId = get().baby?.id;
      const userId = get().user?.id;
      if (!userId || !babyId || (report.babyId && report.babyId !== babyId) ||
        (get().selectedBabyId && get().selectedBabyId !== babyId)) throw new Error("请核对当前宝宝后再保存报告");
      const newReport = await request<MedicalReport>("/api/medical/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...report, babyId, clientId: crypto.randomUUID() }),
      });
      if (newReport.babyId !== babyId) throw new Error("报告与当前宝宝不匹配，请刷新核对");
      if (get().user?.id !== userId || get().baby?.id !== babyId) return newReport;
      invalidateCache("medicalReports");
      if ((report as any).growthData) invalidateCache("growthMeasurements");
      set((state: any) => ({ medicalReports: [newReport, ...state.medicalReports.filter((r: any) => r.id !== newReport.id)] }));
      if ((report as any).growthData) get().fetchGrowthMeasurements(true);
      return newReport;
    } catch (e) { console.error("Failed to add medical report:", e); throw e; }
  },

  deleteMedicalReport: async (id: string) => {
    try {
      const record = get().medicalReports.find((r: MedicalReport) => r.id === id);
      await request<{ success: boolean }>(`/api/medical/reports/${id}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ babyId: get().baby?.id, baseVersion: record?.version }) });
      invalidateCache("medicalReports");
      invalidateCache("growthMeasurements");
      set((state: any) => ({ medicalReports: state.medicalReports.filter((r: any) => r.id !== id) }));
    } catch (e) { console.error("Failed to delete medical report:", e); throw e; }
  },

  updateBook: async (id, data) => {
    try {
      const familyId = get().family?.id;
      const userId = get().user?.id;
      if (!userId || !familyId) throw new Error("请先选择家庭");
      const updated = await request<Book>(`/api/books/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, familyId: get().family?.id, baseVersion: get().books.find((b: Book) => b.id === id)?.version }) });
      if (get().user?.id !== userId || get().family?.id !== familyId) return;
      set((state: any) => ({ books: state.books.map((b: any) => (b.id === id || (b as any).bookId === id ? { ...b, ...updated } : b)) }));
    } catch (e) { console.error("Failed to update book:", e); throw e; }
  },
});

export const growthSlice = {} as any;
