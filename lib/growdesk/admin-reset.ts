import type { FamilyMember } from "@/types";

export function isProtectedPasswordOwner(username: string | undefined) {
  return username === "wangzhuo";
}

export function canResetMemberPassword(
  members: FamilyMember[], familyId: string | undefined, actorId: string | undefined, target: FamilyMember,
) {
  return Boolean(familyId && actorId && target.userId && target.userId !== actorId &&
    target.familyId === familyId && !isProtectedPasswordOwner(target.username) && members.some(member =>
      member.familyId === familyId && member.userId === actorId && member.role === "admin"));
}

export function passwordLengthValid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const length = Array.from(value).length;
  return length >= 8 && length <= 100;
}

export function resetValidationError(password: string, confirmation: string) {
  if (!passwordLengthValid(password)) return "新密码长度应为 8–100 个字符";
  if (password !== confirmation) return "两次输入的密码不一致";
  return null;
}
