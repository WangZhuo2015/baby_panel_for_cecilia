import { execFileSync } from "node:child_process";
import { expect, test as playwrightTest } from "@playwright/test";
import { addDays, getLocalDateStr, getLocalTimeStr } from "../../lib/date";

function runTenantFixture(code: string, args: string[] = []) {
  // Playwright's loader cannot resolve next/headers used by the shared tenant fixture.
  return execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    if (process.env.NODE_ENV !== "test") throw new Error("Run with scripts/test-e2e.sh");
    const { prisma } = await import("./lib/prisma.ts");
    const { createTestTenant, destroyTestTenant } = await import("./tests/helpers/tenant.ts");
    try {
      ${code}
    } finally {
      await prisma.$disconnect();
    }
  `, ...args], { encoding: "utf8", env: { ...process.env, DOTENV_CONFIG_QUIET: "true" } }).trim();
}

const test = playwrightTest.extend<{ babyNickname: string }>({
  babyNickname: async ({ context, baseURL }, provide) => {
    const tenant: { username: string; babyNickname: string; token: string; cookieName: string } = JSON.parse(runTenantFixture(`
      const { AUTH_COOKIE_NAME } = await import("./lib/auth.ts");
      const { username, babyNickname, token } = await createTestTenant(prisma, "medication_browser");
      process.stdout.write(JSON.stringify({ username, babyNickname, token, cookieName: AUTH_COOKIE_NAME }));
    `));
    try {
      await context.addCookies([{ name: tenant.cookieName, value: tenant.token, url: baseURL!, httpOnly: true }]);
      await provide(tenant.babyNickname);
    } finally {
      runTenantFixture(`
        if (!process.argv[1]?.startsWith("test_")) throw new Error("Expected a test account");
        await destroyTestTenant(prisma, process.argv[1]);
      `, [tenant.username]);
    }
  },
});

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "America/Los_Angeles" });

test("records actual medication and shows it in the baby's health history and timeline", async ({ page, babyNickname }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await page.getByRole("link", { name: "用药记录", exact: true }).click();
  await expect(page).toHaveURL(/\/health\/medication$/, { timeout: 30_000 });
  await expect(page.getByText(`${babyNickname}的用药记录`)).toBeVisible();

  await page.getByRole("button", { name: "记用药" }).click();
  const form = page.getByRole("form", { name: "新增用药记录" });
  const administeredAt = new Date();
  const day = getLocalDateStr(administeredAt);
  const time = getLocalTimeStr(administeredAt);
  await form.getByLabel("药名").fill("test_medicine");
  await form.getByLabel("实际用量").fill("0");
  await form.getByLabel("单位").fill("mL");
  await form.getByLabel("用药时间（北京时间）").fill(`${day}T${time}`);
  await form.getByLabel("备注（选填）").fill("test_medication_note");
  await form.getByRole("button", { name: "保存记录" }).click();
  await expect(form.getByRole("alert")).toContainText("大于零");
  await form.getByLabel("实际用量").fill("2.5");
  await form.getByRole("button", { name: "保存记录" }).click();
  await expect(page.getByText("用药记录已保存。")).toBeVisible();

  const history = page.getByRole("region", { name: "用药历史" });
  await expect(history.getByText("2.5 mL")).toBeVisible();
  await expect(history.getByText(`${day} ${time}`)).toBeVisible();
  await expect(history.getByText("test_medication_note")).toBeVisible();

  await page.goto("/");
  await page.getByRole("link", { name: "查看用药记录 test_medicine 2.5 mL" }).click();
  await expect(page).toHaveURL(/\/health\/medication$/, { timeout: 30_000 });
  await page.getByLabel("按日期筛选").fill(addDays(day, -1));
  await expect(page.getByText("这一天没有用药记录。")).toBeVisible();
  await page.getByLabel("按日期筛选").fill(day);
  await expect(history.getByText("2.5 mL")).toBeVisible();

  await history.getByRole("button", { name: "编辑 test_medicine" }).click();
  const editForm = history.getByRole("form", { name: "编辑用药记录" });
  await expect(editForm.getByLabel("用药时间（北京时间）")).toHaveValue(`${day}T${time}`);
  await editForm.getByLabel("实际用量").fill("2.75");
  await editForm.getByLabel("备注（选填）").fill("");
  await editForm.getByRole("button", { name: "保存记录" }).click();
  await expect(history.getByText("2.75 mL")).toBeVisible();
  await expect(history.getByText("test_medication_note")).toHaveCount(0);

  await history.getByRole("button", { name: "删除 test_medicine" }).click();
  await history.getByRole("button", { name: "保留记录" }).click();
  await expect(history.getByText("2.75 mL")).toBeVisible();
  await history.getByRole("button", { name: "删除 test_medicine" }).click();
  await history.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByText("用药记录已删除。")).toBeVisible();
  await expect(page.getByText("这一天没有用药记录。")).toBeVisible();
});

test("checks a planned dose and requires a fresh factual acknowledgement before saving a flagged dose", async ({ page, babyNickname }) => {
  test.setTimeout(180_000);
  const identity = await page.request.get("/api/auth/me", { timeout: 60_000 });
  await expect(identity).toBeOK();
  await page.goto("/health/medication");
  await expect(page.getByText(`${babyNickname}的用药记录`)).toBeVisible({ timeout: 30_000 });
  const empty = page.getByText("还没有用药记录。");
  await expect(empty).toBeVisible();

  await page.getByRole("button", { name: "用药前核对" }).click();
  const planner = page.getByRole("form", { name: "用药前核对" });
  const catalog = planner.getByLabel("常用药（按包装选规格）");
  const medicineName = (await catalog.locator("option").nth(1).textContent())!;
  await catalog.selectOption({ label: medicineName });
  await expect(planner.getByLabel("药名")).toHaveValue(medicineName);
  const instructions = planner.getByRole("complementary", { name: "药品用法与提示" });
  await expect(instructions.getByRole("link", { name: "查看药品资料来源" })).toBeVisible();
  await planner.getByLabel("计划用量").fill("1");
  await planner.getByLabel("单位").fill("mL");
  const tomorrow = addDays(getLocalDateStr(), 1);
  await planner.getByLabel("拟用药时间（北京时间）").fill(`${tomorrow}T08:00`);
  await planner.getByRole("button", { name: "核对用药" }).click();
  await expect(planner.getByRole("region", { name: "用药安全核对结果" })).toContainText("体重");
  await expect(planner.getByRole("checkbox")).toHaveCount(0);
  await expect(empty).toBeVisible();
  await planner.getByRole("button", { name: "取消" }).click();

  await page.getByRole("button", { name: "记用药" }).click();
  const editor = page.getByRole("form", { name: "新增用药记录" });
  await editor.getByLabel("常用药（按包装选规格）").selectOption({ label: medicineName });
  await editor.getByLabel("实际用量").fill("99");
  await editor.getByLabel("单位").fill("mL");
  await editor.getByLabel("本次核实的体重（kg，选填）").fill("10");
  await editor.getByRole("button", { name: "保存记录", exact: true }).click();
  const acknowledgement = editor.getByRole("checkbox", { name: /实际用药/ });
  await expect(acknowledgement).not.toBeChecked();
  await expect(editor.getByRole("region", { name: "用药安全核对结果" })).toContainText("超过单次");
  const confirmedSave = editor.getByRole("button", { name: "保存实际用药记录" });
  await expect(confirmedSave).toBeDisabled();
  await expect(empty).toBeVisible();
  await acknowledgement.check();
  await expect(confirmedSave).toBeEnabled();

  await editor.getByLabel("实际用量").fill("98");
  await expect(acknowledgement).toHaveCount(0);
  await editor.getByRole("button", { name: "保存记录", exact: true }).click();
  await expect(acknowledgement).not.toBeChecked();
  await expect(confirmedSave).toBeDisabled();
  await acknowledgement.check();
  await confirmedSave.click();
  await expect(page.getByText("用药记录已保存。")).toBeVisible();
  const history = page.getByRole("region", { name: "用药历史" });
  await expect(history.getByText(medicineName, { exact: true })).toBeVisible();
  await expect(history.getByText("98 mL", { exact: true })).toBeVisible();
});
