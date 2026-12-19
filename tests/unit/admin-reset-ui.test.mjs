import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("reset dialog validates, clears secrets, handles denial and confirms sign-in", async t => {
  const bundle = await build({
    stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
      import { createRoot } from "react-dom/client";
      import { ToastProvider } from "./components/ui/Toast";
      import { AdminResetPassword } from "./components/user/AdminResetPassword";
      createRoot(document.body).render(<ToastProvider>
        <AdminResetPassword member={{id:"test_membership", userId:"test_user", displayName:"test_member"}} />
      </ToastProvider>);
    ` },
    write: false, bundle: true, jsx: "automatic",
  });
  const executablePath = process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    (existsSync(chromium.executablePath()) ? chromium.executablePath() : "/snap/bin/chromium");
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  page.setDefaultTimeout(5000);
  await page.evaluate(() => {
    window.calls = 0;
    window.fetch = async (url, init) => {
      window.calls++;
      const body = JSON.parse(init.body);
      window.correct = url === "/api/auth/password/admin-reset" && init.method === "POST" &&
        body.targetUserId === "test_user" && body.newPassword === "x".repeat(8) && Object.keys(body).length === 2;
      return window.calls === 1 ? Response.json({ error: "只有家庭管理员可以重置成员密码" }, { status: 403 })
        : Response.json({ success: true });
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const open = page.getByRole("button", { name: "为test_member重置密码" });
  await open.click();
  const fields = page.locator('dialog input[type="password"]');
  const submit = async (length, confirmLength) => {
    await fields.evaluateAll((inputs, lengths) => {
      inputs.forEach((input, i) => { input.value = "x".repeat(lengths[i]); });
    }, [length, confirmLength]);
    await page.getByText("确认重置").click();
  };
  await submit(7, 7);
  await page.getByRole("alert").filter({ hasText: "8–100" }).waitFor();
  await submit(8, 9);
  await page.getByRole("alert").filter({ hasText: "不一致" }).waitFor();
  assert.equal(await page.evaluate(() => window.calls), 0);
  await page.keyboard.press("Escape");
  await open.click();
  const cleared = () => fields.evaluateAll(inputs => inputs.length === 2 && inputs.every(input => !input.value));
  assert.ok(await cleared());
  await submit(8, 8);
  await page.getByRole("alert").filter({ hasText: "家庭管理员" }).waitFor();
  assert.ok(await cleared());
  await submit(8, 8);
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByText("的密码已重置，需使用新密码重新登录").waitFor();
  assert.ok(await page.evaluate(() => window.calls === 2 && window.correct));
});
