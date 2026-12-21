import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformSync } from "esbuild";
import { testModelAccess, testModelOwner } from "../helpers/model-access";

const nodeRequire = createRequire(import.meta.url);
function renderFamily(username: string, granted = true) {
  const family = { id: "test_family", name: "test_family" };
  const baby = { id: "test_baby", nickname: "test_baby", familyId: family.id };
  const user = { id: "test_actor", username: "test_actor" };
  const actor = { ...user, familyId: family.id, userId: user.id, role: "admin", displayName: user.id };
  const target = { ...actor, username, userId: "test_target", id: "test_target", role: "member" };
  const state = {
    family, baby, user, families: [family], babies: [baby], selectedBabyId: baby.id,
    familyMembers: [actor, target], familyManagementSupported: true, babyMembersSupported: true,
    babyMembers: (granted ? [actor, target] : [actor]).map(({ userId, role }) => ({ babyId: baby.id, userId, role })),
  };
  const boundary: Record<string, unknown> = {
    "@/lib/llm-access": testModelAccess, "../llm-access": testModelAccess,
    "@/stores/useBabyStore": { useBabyStore: () => state },
    "next/navigation": { useRouter: () => ({}) },
    "@/lib/version": { APP_VERSION: "test_version" },
    "./FamilyControls": { FamilyControls: () => null },
    "@/components/ui/Toast": { useToast: () => ({}) },
    "@/components/ui/CuteCard": { CuteCard: "article" },
    "@/components/ui/CuteButton": { CuteButton: "button" },
    "@/components/user/AdminResetPassword": { AdminResetPassword: () => "重置密码" },
  };
  function load(file: string) {
    const source = readFileSync(new URL("../../" + file, import.meta.url), "utf8");
    const code = transformSync(source, { format: "cjs", loader: "tsx", jsx: "automatic" }).code;
    const module = { exports: {} as Record<string, unknown> };
    vm.runInNewContext(code, { module, exports: module.exports, require(id: string) {
      if (id in boundary) return boundary[id];
      if (id.startsWith("@/components/") || id === "lucide-react") return new Proxy({}, { get: () => () => null });
      return nodeRequire(id);
    } });
    return module.exports;
  }
  boundary["@/lib/growdesk/admin-reset"] = load("lib/growdesk/admin-reset.ts");
  const Page = load("app/family/page.tsx").default as ComponentType;
  return renderToStaticMarkup(createElement(Page));
}

test("family and baby administrators cannot change existing system administrator access", () => {
  const protectedView = renderFamily(testModelOwner);
  assert.match(protectedView, /系统最高管理员/);
  assert.match(protectedView, /家庭管理员负责本家庭/);
  assert.match(protectedView, /宝宝管理员只管理指定宝宝/);
  const ordinaryView = renderFamily("test_other");
  assert.doesNotMatch(ordinaryView, /系统最高管理员/);
  for (const button of ["设为管理员", "移除", "重置密码", "设为宝宝管理员", "撤回访问"]) {
    assert.ok(!protectedView.includes(button), button);
    assert.ok(ordinaryView.includes(button), button);
  }
  assert.match(renderFamily(testModelOwner, false), /授权访问/);
});
