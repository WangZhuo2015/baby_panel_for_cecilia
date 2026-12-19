"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { CuteButton } from "@/components/ui/CuteButton";
import { CuteInput } from "@/components/ui/CuteInput";
import { useToast } from "@/components/ui/Toast";
import { resetValidationError } from "@/lib/growdesk/admin-reset";
import { request } from "@/stores/slices/helpers";
import type { FamilyMember } from "@/types";

export function AdminResetPassword({ member }: { member: FamilyMember }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { showToast } = useToast();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const newPassword = String(fields.get("newPassword") ?? "");
    const invalid = resetValidationError(newPassword, String(fields.get("confirmation") ?? ""));
    setError(invalid);
    if (invalid) return;

    setBusy(true);
    form.reset();
    try {
      const result = await request<{ success: true }>("/api/auth/password/admin-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUserId: member.userId, newPassword }),
      });
      if (result.success !== true) throw new Error("未能确认密码重置结果");
      dialog.current?.close();
      showToast(`${member.displayName} 的密码已重置，需使用新密码重新登录`, "success");
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError) ? err.message : "重置密码失败，请检查网络后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <CuteButton size="sm" variant="secondary" className="shrink-0"
        aria-label={`为${member.displayName}重置密码`} onClick={() => dialog.current?.showModal()}>
        重置密码
      </CuteButton>
      <dialog ref={dialog} aria-labelledby={titleId}
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-3xl bg-card p-5 text-text-primary shadow-soft backdrop:bg-black/40"
        onCancel={event => { if (busy) event.preventDefault(); }}
        onClose={() => {
          dialog.current?.querySelector("form")?.reset();
          setError(null);
        }}>
        <form method="post" onSubmit={submit} className="space-y-4">
          <h2 id={titleId} className="text-lg font-bold">重置成员密码</h2>
          <p className="text-sm text-text-secondary break-words">
            重置后，{member.displayName}{member.username && `（@${member.username}）`} 将在所有设备上退出登录，需要使用新密码重新登录。
          </p>
          <CuteInput type="password" name="newPassword" label="新密码" placeholder="8–100 个字符"
            autoComplete="new-password" required disabled={busy} />
          <CuteInput type="password" name="confirmation" label="确认新密码" placeholder="再次输入新密码"
            autoComplete="new-password" required disabled={busy} />
          {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
          <div className="flex justify-end gap-2">
            <CuteButton variant="ghost" disabled={busy} onClick={() => dialog.current?.close()}>取消</CuteButton>
            <CuteButton type="submit" disabled={busy}>{busy ? "重置中…" : "确认重置"}</CuteButton>
          </div>
        </form>
      </dialog>
    </>
  );
}
