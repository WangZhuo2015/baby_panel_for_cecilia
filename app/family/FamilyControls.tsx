"use client";

import { useEffect, useState } from "react";
import { Check, Plus, UserPlus } from "lucide-react";
import { CuteButton } from "@/components/ui/CuteButton";
import { CuteCard } from "@/components/ui/CuteCard";
import { CuteInput } from "@/components/ui/CuteInput";
import { useBabyStore } from "@/stores/useBabyStore";

export type RunFamilyAction = (action: () => Promise<unknown>, message: string) => Promise<boolean>;

const labels = { create: "创建家庭", join: "加入家庭", rename: "修改名称" };
type Mode = keyof typeof labels;

export function FamilyControls({ admin, run }: { admin: boolean; run: RunFamilyAction }) {
  const { family, families, createFamily, selectFamily, joinFamily, renameFamily, familyManagementSupported } = useBabyStore();
  const [mode, setMode] = useState<Mode | null>(!familyManagementSupported ? "join" : family ? null : "create");
  const [value, setValue] = useState("");

  useEffect(() => {
    if (window.location.hash === "#join") setMode("join");
    if (window.location.hash === "#create" && familyManagementSupported) setMode("create");
  }, [familyManagementSupported]);

  function choose(next: Mode) {
    setMode(next === mode && family ? null : next);
    setValue(next === "rename" ? family?.name ?? "" : "");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const input = value.trim();
    if (!mode || !input) return;
    const success = mode === "join"
      ? await run(() => joinFamily(input.toUpperCase()), "已加入家庭，已有宝宝需单独授权")
      : mode === "rename"
        ? await run(() => renameFamily(input), "家庭名称已更新")
        : await run(() => createFamily(input), "已创建家庭，可以添加宝宝或邀请家人了");
    if (success) {
      setValue("");
      setMode(null);
      if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }

  return (
    <CuteCard className="my-4 space-y-3">
      {family ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-text-muted">当前家庭</p>
              <h2 className="font-bold text-text-primary break-all">{family.name}</h2>
            </div>
            {admin && familyManagementSupported && (
              <CuteButton size="sm" variant="ghost" aria-expanded={mode === "rename"} onClick={() => choose("rename")}>修改名称</CuteButton>
            )}
          </div>
          {families.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="切换家庭">
              {families.map(item => (
                <button key={item.id} type="button" aria-pressed={item.id === family.id}
                  className="inline-flex items-center gap-1 rounded-2xl px-3 py-2 text-sm text-text-secondary bg-primary-soft/50 aria-pressed:bg-primary aria-pressed:text-white"
                  disabled={item.id === family.id}
                  onClick={() => run(() => selectFamily(item.id), "已切换家庭")}>
                  {item.id === family.id && <Check size={15} className="shrink-0" />}
                  <span className="break-all">{item.name}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-text-secondary">你还没有加入家庭。{familyManagementSupported ? "可以创建自己的家庭，或使用家人分享的邀请码加入。" : "请使用家人分享的邀请码加入。"}</p>
      )}
      <div className="flex gap-2">
        {familyManagementSupported && (
          <CuteButton fullWidth variant={mode === "create" ? "primary" : "secondary"} aria-expanded={mode === "create"} onClick={() => choose("create")}>
            <Plus size={16} className="mr-1" />创建家庭
          </CuteButton>
        )}
        <CuteButton fullWidth variant={mode === "join" ? "primary" : "secondary"} aria-expanded={mode === "join"} onClick={() => choose("join")}>
          <UserPlus size={16} className="mr-1" />加入家庭
        </CuteButton>
      </div>
      {mode && (mode !== "rename" || admin) && (
        <form onSubmit={submit} className="space-y-3">
          <CuteInput key={mode} label={mode === "join" ? "家庭邀请码" : "家庭名称"} required
            className="w-full min-w-0" maxLength={mode === "join" ? 64 : 100}
            placeholder={mode === "join" ? "输入家人分享的完整邀请码" : "输入家庭名称"}
            value={value} onChange={e => setValue(e.target.value)} />
          <CuteButton type="submit" fullWidth disabled={!value.trim() || (mode === "rename" && value.trim() === family?.name)}>
            确认{labels[mode]}
          </CuteButton>
        </form>
      )}
    </CuteCard>
  );
}
