"use client";
import { QueuedRecordError } from "@/lib/outbox";
import { clearNursingTimer, recordScopeKey } from "@/lib/record-scope";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AppHeader } from "@/components/ui/AppHeader";
import { useToast } from "@/components/ui/Toast";
import { useBabyStore } from "@/stores/useBabyStore";
import { FeedingForm } from "@/components/records/FeedingForm";
import { useRecordIdentityReady } from "@/lib/hooks/useRecordIdentityReady";

export default function FeedingRecordPage() {
  const router = useRouter();
  const { showToast } = useToast();
  const addFeedingRecord = useBabyStore((s) => s.addFeedingRecord);
  const fetchFeedingRecords = useBabyStore((s) => s.fetchFeedingRecords);
  const identityReady = useRecordIdentityReady();

  const scope = useBabyStore(recordScopeKey);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await fetchFeedingRecords(undefined, true);
    } finally {
      setTimeout(() => setRefreshing(false), 500);
    }
  };

  const handleSubmit = async (data: any) => {
    if (saving || !scope) return;
    setSaving(true);
    try {
      await addFeedingRecord(data);
      clearNursingTimer(scope, data.type);
      showToast("喂养记录已保存 ✨");
      setTimeout(() => router.push("/"), 500);
    } catch (err: any) {
      showToast(err?.message || "保存失败，请重试");
      if (err instanceof QueuedRecordError) {
        clearNursingTimer(scope, data.type);
        router.push("/");
        return;
      }
      setSaving(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-bg max-w-md mx-auto px-4 pt-4 pb-36">
      <AppHeader
        title="记录喂养"
        showBack
        onRefresh={handleRefresh}
        refreshing={refreshing}
      />

      <div className="mt-3">
        <FeedingForm key={scope}
          mode="create"
          onSubmit={handleSubmit}
          saving={saving || !identityReady}
        />
      </div>
    </div>
  );
}
