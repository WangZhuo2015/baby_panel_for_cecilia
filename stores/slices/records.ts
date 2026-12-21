"use client";
import { clearScopedData, persistSelection } from "./auth";
import { selectView } from "./helpers";
import { QueuedRecordError, enqueueOutbox, isRetryableSubmitError } from "@/lib/outbox";
import { _fetchedAt, isFresh, markFetched, invalidateCache, dedup, toQuery, GROWDESK_EXTENDED_REPRESENTATION_HEADERS } from "./helpers";
import { request, isAuthError } from "./helpers";
import { getLocalDateStr } from "@/lib/date";
import { recordWriteContext } from "@/lib/growdesk/record-write-context";
import type { Baby, Family, FeedingRecord, SleepRecord, DiaperRecord, FoodLogRecord, DailySummary, TimelineEntry, AiDailySummaryResult } from "@/types";

export interface RecordsSlice {
  baby: Baby | null;
  feedingRecords: FeedingRecord[];
  sleepRecords: SleepRecord[];
  diaperRecords: DiaperRecord[];
  foodLogRecords: FoodLogRecord[];
  timeline: TimelineEntry[];
  dailySummary: DailySummary | null;
  aiDailySummary: AiDailySummaryResult | null;
  aiDailySummaryLoading: boolean;
  aiDailySummaryError: string | null;
  fetchBaby: (force?: boolean) => Promise<void>;
  saveBaby: (data: { nickname: string; birthDate: string; gender: string; familyId?: string; gestationalAge?: number; gestationalDays?: number; avatarUrl?: string | null }) => Promise<void>;
  fetchFeedingRecords: (date?: string, force?: boolean) => Promise<void>;
  fetchSleepRecords: (force?: boolean) => Promise<void>;
  fetchDiaperRecords: (force?: boolean) => Promise<void>;
  fetchFoodLogRecords: (date?: string, force?: boolean) => Promise<void>;
  fetchDailySummary: (date?: string, force?: boolean) => Promise<void>;
  fetchTimeline: (date?: string, force?: boolean) => Promise<void>;
  fetchAiDailySummary: (date?: string, force?: boolean) => Promise<AiDailySummaryResult | null>;
  refreshAll: (date?: string) => Promise<void>;
  pollActiveData: (date?: string) => Promise<void>;
  addFeedingRecord: (record: Partial<FeedingRecord>) => Promise<void>;
  addSleepRecord: (record: Partial<SleepRecord>) => Promise<void>;
  addDiaperRecord: (record: Partial<DiaperRecord>) => Promise<void>;
  addFoodLogRecord: (record: Partial<FoodLogRecord>) => Promise<void>;
  updateTimelineRecord: (type: TimelineEntry['type'], id: string, patch: Record<string, unknown>) => Promise<void>;
  deleteTimelineRecord: (type: TimelineEntry['type'], id: string) => Promise<void>;
}

function currentBabyId(get: any): string {
  const state = get();
  const loadedId = typeof state.baby?.id === "string" ? state.baby.id.trim() : "";
  const selectedId = typeof state.selectedBabyId === "string" ? state.selectedBabyId.trim() : "";
  if (loadedId && selectedId && loadedId !== selectedId) throw new Error("宝宝正在切换，请稍后重试");
  const babyId = selectedId || loadedId;
  if (!babyId) throw new Error("请先选择宝宝");
  return babyId;
}

function isCurrentBaby(get: any, babyId: string): boolean {
  const state = get();
  const loadedId = typeof state.baby?.id === "string" ? state.baby.id.trim() : "";
  const selectedId = typeof state.selectedBabyId === "string" ? state.selectedBabyId.trim() : "";
  return loadedId === babyId && (!selectedId || selectedId === babyId);
}

export function verifiedOutboxIdentity(get: any): { userId: string; familyId: string; babyId: string } {
  const state = get();
  const userId = typeof state.user?.id === "string" ? state.user.id.trim() : "";
  const familyId = typeof state.family?.id === "string" ? state.family.id.trim() : "";
  const babyId = currentBabyId(get);
  if (!userId || !familyId) {
    throw new Error("身份尚未加载完成，请联网刷新后重试");
  }
  if (state.baby?.familyId && state.baby.familyId !== familyId) {
    throw new Error("宝宝所属家庭正在切换，请稍后重试");
  }
  return { userId, familyId, babyId };
}

export function isCurrentWriteIdentity(
  get: any,
  identity: { userId: string; familyId: string; babyId: string },
): boolean {
  const state = get();
  return state.user?.id === identity.userId
    && state.family?.id === identity.familyId
    && state.baby?.id === identity.babyId
    && state.baby?.familyId === identity.familyId
    && state.selectedBabyId === identity.babyId;
}

function mergeRecord(rows: any[], saved: any, field: string) {
  const time = (row: any) => field === "date" ? Date.parse(`${row.date}T${row.time || "00:00"}+08:00`) : Date.parse(row[field]);
  return [saved, ...rows.filter(row => row.id !== saved.id)].sort((a, b) => time(b) - time(a));
}

export const createRecordsSlice = (set: any, get: any): RecordsSlice => ({
  baby: null,
  feedingRecords: [],
  sleepRecords: [],
  diaperRecords: [],
  foodLogRecords: [],
  dailySummary: null,
  timeline: [],
  aiDailySummary: null,
  aiDailySummaryLoading: false,
  aiDailySummaryError: null,

  fetchBaby: async (force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!force && get().baby && isFresh('baby')) return;
    if (force) invalidateCache('baby');
    const selectedId = get().selectedBabyId || get().baby?.id;
    const userId = get().user?.id;
    const familyId = get().family?.id;
    // The unscoped endpoint can default to another household's first baby.
    if ((familyId || get().familyManagementSupported) && !selectedId) return;
    const loadedId = get().baby?.id;
    const selected = get().selectedBabyId;
    const key = `baby:${userId}:${familyId}:${selectedId}`;
    return dedup(key, async (current) => {
      try {
        const data = await request<Baby>(`/api/baby${toQuery({ babyId: selectedId })}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current() || get().user?.id !== userId || get().family?.id !== familyId || get().baby?.id !== loadedId || get().selectedBabyId !== selected) return;
        if ((selectedId && data?.id !== selectedId) || (familyId && data?.familyId && data.familyId !== familyId)) return;
        set({ baby: data ?? null, selectedBabyId: data?.id ?? null });
        markFetched('baby');
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch baby:", e);
      }
    });
  },

  saveBaby: async (data) => {
    try {
      const existing = get().baby;
      const userId = get().user?.id;
      const familyId = get().family?.id;
      const updated = await request<Baby>("/api/baby", {
        method: existing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, ...(existing ? { babyId: existing.id } : {}) }),
      });
      if (get().user?.id !== userId || get().family?.id !== familyId || get().baby?.id !== existing?.id) return;
      if (existing && updated.id !== existing.id) throw new Error("宝宝资料与当前选择不匹配");
      const targetFamilyId = data.familyId ?? familyId;
      if (!updated?.id || (targetFamilyId && updated.familyId && updated.familyId !== targetFamilyId)) throw new Error("宝宝资料与家庭不匹配");
      const ownerId = updated.familyId ?? targetFamilyId;
      const baby = { ...updated, familyId: ownerId };
      const babies = [...(get().babies ?? []).filter((item: Baby) => item.id !== updated.id), baby];
      const families = (get().families ?? []).map((item: Family) => item.id === ownerId
        ? { ...item, babies: babies.filter(entry => entry.familyId === ownerId) } : item);
      const family = families.find((item: Family) => item.id === ownerId) ?? get().family;
      if (family?.id !== familyId || !existing) {
        invalidateCache();
        clearScopedData(set);
      }
      set({ baby, selectedBabyId: baby.id, family, babies, families,
        familyMembers: family?.id !== familyId ? [] : get().familyMembers });
      persistSelection(userId, family?.id ?? null, baby.id);
      invalidateCache('baby');
      invalidateCache('user');
    } catch (e) {
      console.error("Failed to save baby:", e);
      throw e;
    }
  },

  fetchFeedingRecords: async (date?: string, force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `feedingRecords:${babyId || ''}:${date || ''}`;
    selectView(key);
    if (!force && get().feedingRecords.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ date, babyId });
        const data = await request<FeedingRecord[]>(`/api/records/feeding${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (get().baby?.id !== babyId) return;
        set({ feedingRecords: data || [] });
        markFetched(key);
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch feeding records:", e);
      }
    });
  },

  fetchSleepRecords: async (force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `sleepRecords:${babyId || ''}`;
    selectView(key);
    if (!force && get().sleepRecords.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ babyId });
        const data = await request<SleepRecord[]>(`/api/records/sleep${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (get().baby?.id !== babyId) return;
        set({ sleepRecords: data || [] });
        markFetched(key);
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch sleep records:", e);
      }
    });
  },

  fetchDiaperRecords: async (force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `diaperRecords:${babyId || ''}`;
    selectView(key);
    if (!force && get().diaperRecords.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ babyId });
        const data = await request<DiaperRecord[]>(`/api/records/diaper${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (get().baby?.id !== babyId) return;
        set({ diaperRecords: data || [] });
        markFetched(key);
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch diaper records:", e);
      }
    });
  },

  fetchFoodLogRecords: async (date?: string, force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    let babyId: string;
    try { babyId = currentBabyId(get); } catch { return; }
    const key = `foodLogRecords:${babyId || ''}:${date || ''}`;
    selectView(key);
    if (!force && get().foodLogRecords.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ date, babyId });
        const data = await request<FoodLogRecord[]>(`/api/food/logs${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (!isCurrentBaby(get, babyId)) return;
        set({ foodLogRecords: data || [] });
        markFetched(key);
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch food log records:", e);
      }
    });
  },

  fetchDailySummary: async (date?: string, force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `dailySummary:${babyId || ''}:${date || ''}`;
    selectView(key);
    if (!force && get().dailySummary && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ date, babyId });
        const data = await request<DailySummary>(`/api/records/daily-summary${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (get().baby?.id !== babyId) return;
        set({ dailySummary: data });
        markFetched(key);
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch daily summary:", e);
      }
    });
  },

  fetchTimeline: async (date?: string, force?: boolean) => {
    if (!get().user && !get().authLoading) return;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return;
    const key = `timeline:${babyId || ''}:${date || ''}`;
    selectView(key);
    if (!force && get().timeline.length > 0 && isFresh(key)) return;
    if (force) invalidateCache(key);
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ date, babyId });
        const data = await request<TimelineEntry[]>(`/api/records/timeline${query}`, {
          headers: GROWDESK_EXTENDED_REPRESENTATION_HEADERS,
        });
        if (!current()) return;
        if (get().baby?.id !== babyId) return;
        set({ timeline: data || [] });
        markFetched(key);
      } catch (e) {
        if (!isAuthError(e)) console.error("Failed to fetch timeline:", e);
      }
    });
  },

  fetchAiDailySummary: async (date?: string, force?: boolean) => {
    if (!get().user && !get().authLoading) return null;
    if (!get().baby?.id) await get().fetchBaby();
    const babyId = get().baby?.id;
    if (!babyId) return null;
    const key = `aiDailySummary:${babyId || ''}:${date || ''}`;
    selectView(key);
    if (!force && get().aiDailySummary && get().aiDailySummary.date === (date || getLocalDateStr()) && isFresh(key)) {
      return get().aiDailySummary;
    }
    if (force) invalidateCache(key);
    set({ aiDailySummaryLoading: true, aiDailySummaryError: null });
    return dedup(key, async (current) => {
      try {
        const query = toQuery({ date, babyId, force: force ? "1" : undefined });
        const res = await request<{ summary: AiDailySummaryResult }>(`/api/ai/daily-summary${query}`);
        if (!current()) return null;
        if (get().baby?.id !== babyId) return null;
        if (res?.summary) {
          set({ aiDailySummary: res.summary, aiDailySummaryLoading: false, aiDailySummaryError: null });
          markFetched(key);
          return res.summary;
        }
        set({ aiDailySummaryLoading: false });
        return null;
      } catch (e: any) {
        if (!current() || get().baby?.id !== babyId) return null;
        if (!isAuthError(e)) {
          console.error("Failed to fetch AI daily summary:", e);
          set({ aiDailySummaryLoading: false, aiDailySummaryError: e?.message || "获取 AI 总结失败" });
        } else {
          set({ aiDailySummaryLoading: false });
        }
        return null;
      }
    });
  },

  refreshAll: async (date?: string) => {
    invalidateCache("dailySummary");
    invalidateCache("aiDailySummary");
    invalidateCache("timeline");
    invalidateCache("feedingRecords");
    invalidateCache("sleepRecords");
    invalidateCache("diaperRecords");
    invalidateCache("foodLogRecords");
    invalidateCache("growthMeasurements");
    invalidateCache("medicalReports");
    const scope = get().baby?.id;
    await get().fetchBaby(true);
    if (!get().baby?.id || (scope && get().baby.id !== scope)) return;
    await Promise.allSettled([
      get().fetchDailySummary(date, true),
      get().fetchAiDailySummary(date, true),
      get().fetchTimeline(date, true),
      get().fetchFeedingRecords(date, true),
      get().fetchSleepRecords(true),
      get().fetchDiaperRecords(true),
      get().fetchFoodLogRecords(date, true),
      get().fetchGrowthMeasurements(true),
      get().fetchMedicalReports(undefined, true),
    ]);
  },

  pollActiveData: async (date?: string) => {
    if (!get().user || !get().baby?.id) return;
    invalidateCache("dailySummary");
    invalidateCache("timeline");
    invalidateCache("feedingRecords");
    invalidateCache("sleepRecords");
    invalidateCache("diaperRecords");
    invalidateCache("foodLogRecords");
    await Promise.allSettled([
      get().fetchDailySummary(date, true),
      get().fetchTimeline(date, true),
      get().fetchFeedingRecords(date, true),
      get().fetchSleepRecords(true),
      get().fetchDiaperRecords(true),
      get().fetchFoodLogRecords(date, true),
    ]);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("baby:data-polled"));
    }
  },

  addFeedingRecord: async (record) => {
    const identity = verifiedOutboxIdentity(get);
    const clientId = crypto.randomUUID();
    const payload = { ...record, babyId: identity.babyId, clientId };
    try {
      const newRecord = (await request<FeedingRecord>("/api/records/feeding", {
        method: "POST",
        headers: { ...GROWDESK_EXTENDED_REPRESENTATION_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })) as FeedingRecord;
      if (!isCurrentWriteIdentity(get, identity)) return;
      if (!newRecord?.id || ("babyId" in newRecord && newRecord.babyId && newRecord.babyId !== identity.babyId)) throw new Error("记录回执与当前宝宝不匹配");
      invalidateCache("feedingRecords");
      invalidateCache("dailySummary");
      invalidateCache("timeline");
      set((state: any) => ({ feedingRecords: mergeRecord(state.feedingRecords, newRecord, "timestamp") }));
      get().fetchDailySummary(undefined, true);
      get().fetchTimeline(undefined, true);
    } catch (e) {
      if (isRetryableSubmitError(e)) {
        await enqueueOutbox({
          clientId,
          url: "/api/records/feeding",
          body: payload as any,
          createdAt: Date.now(),
          ...identity,
        });
        throw new QueuedRecordError();
      }
      console.error("Failed to add feeding record:", e);
      throw e;
    }
  },

  addSleepRecord: async (record) => {
    const identity = verifiedOutboxIdentity(get);
    const clientId = crypto.randomUUID();
    const payload = { ...record, babyId: identity.babyId, clientId };
    try {
      const newRecord = (await request<SleepRecord>("/api/records/sleep", {
        method: "POST",
        headers: { ...GROWDESK_EXTENDED_REPRESENTATION_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })) as SleepRecord;
      if (!isCurrentWriteIdentity(get, identity)) return;
      if (!newRecord?.id || ("babyId" in newRecord && newRecord.babyId && newRecord.babyId !== identity.babyId)) throw new Error("记录回执与当前宝宝不匹配");
      invalidateCache("sleepRecords");
      invalidateCache("dailySummary");
      invalidateCache("timeline");
      set((state: any) => ({ sleepRecords: mergeRecord(state.sleepRecords, newRecord, "startTime") }));
      get().fetchDailySummary(undefined, true);
      get().fetchTimeline(undefined, true);
    } catch (e) {
      if (isRetryableSubmitError(e)) {
        await enqueueOutbox({
          clientId,
          url: "/api/records/sleep",
          body: payload as any,
          createdAt: Date.now(),
          ...identity,
        });
        throw new QueuedRecordError();
      }
      console.error("Failed to add sleep record:", e);
      throw e;
    }
  },

  addDiaperRecord: async (record) => {
    const identity = verifiedOutboxIdentity(get);
    const clientId = crypto.randomUUID();
    const payload = { ...record, babyId: identity.babyId, clientId };
    try {
      const newRecord = (await request<DiaperRecord>("/api/records/diaper", {
        method: "POST",
        headers: { ...GROWDESK_EXTENDED_REPRESENTATION_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })) as DiaperRecord;
      if (!isCurrentWriteIdentity(get, identity)) return;
      if (!newRecord?.id || ("babyId" in newRecord && newRecord.babyId && newRecord.babyId !== identity.babyId)) throw new Error("记录回执与当前宝宝不匹配");
      invalidateCache("diaperRecords");
      invalidateCache("dailySummary");
      invalidateCache("timeline");
      set((state: any) => ({ diaperRecords: mergeRecord(state.diaperRecords, newRecord, "timestamp") }));
      get().fetchDailySummary(undefined, true);
      get().fetchTimeline(undefined, true);
    } catch (e) {
      if (isRetryableSubmitError(e)) {
        await enqueueOutbox({
          clientId,
          url: "/api/records/diaper",
          body: payload as any,
          createdAt: Date.now(),
          ...identity,
        });
        throw new QueuedRecordError();
      }
      console.error("Failed to add diaper record:", e);
      throw e;
    }
  },

  addFoodLogRecord: async (record) => {
    const identity = verifiedOutboxIdentity(get);
    const clientId = crypto.randomUUID();
    const babyId = identity.babyId;
    const payload = { ...record, babyId, clientId };
    try {
      const newRecord = (await request<FoodLogRecord>("/api/food/logs", {
        method: "POST",
        headers: { ...GROWDESK_EXTENDED_REPRESENTATION_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })) as FoodLogRecord;
      if (!isCurrentWriteIdentity(get, identity)) return;
      if (!newRecord?.id || ("babyId" in newRecord && newRecord.babyId && newRecord.babyId !== identity.babyId)) throw new Error("记录回执与当前宝宝不匹配");
      invalidateCache("foodLogRecords");
      invalidateCache("foodPlans");
      invalidateCache("dailySummary");
      invalidateCache("timeline");
      set((state: any) => ({ foodLogRecords: mergeRecord(state.foodLogRecords, newRecord, "date") }));
      get().fetchDailySummary(undefined, true);
      get().fetchTimeline(undefined, true);
    } catch (e) {
      if (isRetryableSubmitError(e)) {
        await enqueueOutbox({
          clientId,
          url: "/api/food/logs",
          body: payload as any,
          createdAt: Date.now(),
          ...identity,
        });
        throw new QueuedRecordError();
      }
      console.error("Failed to add food log record:", e);
      throw e;
    }
  },

  updateTimelineRecord: async (type, id, patch) => {
    const endpoint = type === "food" ? "/api/food/logs" : `/api/records/${type}`;
    const babyId = currentBabyId(get);
    try {
      const updated = await request<Record<string, unknown>>(endpoint, {
        method: "PUT",
        headers: { ...GROWDESK_EXTENDED_REPRESENTATION_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...recordWriteContext(get(), type, id), ...patch, babyId }),
      });
      if (!isCurrentBaby(get, babyId)) return;
      const listKey = type === "feeding" ? "feedingRecords" : type === "sleep" ? "sleepRecords" : type === "diaper" ? "diaperRecords" : "foodLogRecords";
      set((state: any) => ({
        [listKey]: state[listKey].some((row: { id: string }) => row.id === id)
          ? mergeRecord(state[listKey], { ...state[listKey].find((row: { id: string }) => row.id === id), ...updated }, type === "sleep" ? "startTime" : type === "food" ? "date" : "timestamp")
          : state[listKey],
      } as any));
      invalidateCache("feedingRecords");
      invalidateCache("sleepRecords");
      invalidateCache("diaperRecords");
      invalidateCache("foodLogRecords");
      invalidateCache("dailySummary");
      invalidateCache("timeline");
      await Promise.all([get().fetchDailySummary(undefined, true), get().fetchTimeline(undefined, true)]);
    } catch (e) {
      console.error("Failed to update timeline record:", e);
      throw e;
    }
  },

  deleteTimelineRecord: async (type, id) => {
    const endpoint = type === "food" ? "/api/food/logs" : type === "supplement" ? "/api/nutrition/records" : `/api/records/${type}`;
    const babyId = currentBabyId(get);
    try {
      await request<{ success: boolean }>(endpoint, {
        method: "DELETE",
        headers: { ...GROWDESK_EXTENDED_REPRESENTATION_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...recordWriteContext(get(), type, id), babyId }),
      });
      if (!isCurrentBaby(get, babyId)) return;
      const listKey = type === "feeding" ? "feedingRecords" : type === "sleep" ? "sleepRecords" : type === "diaper" ? "diaperRecords" : type === "food" ? "foodLogRecords" : null;
      if (listKey) {
        set((state: any) => ({
          [listKey]: (state as any)[listKey]?.filter((r: { id: string }) => r.id !== id) || [],
        } as any));
      }
      invalidateCache("feedingRecords");
      invalidateCache("sleepRecords");
      invalidateCache("diaperRecords");
      invalidateCache("foodLogRecords");
      invalidateCache("dailySummary");
      invalidateCache("timeline");
      await Promise.all([get().fetchDailySummary(undefined, true), get().fetchTimeline(undefined, true)]);
    } catch (e) {
      console.error("Failed to delete timeline record:", e);
      throw e;
    }
  },
});

export const recordsSlice = {} as any;
