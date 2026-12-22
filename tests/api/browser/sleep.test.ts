import { resolve } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { webkit } from "playwright";
import { getTestServerUrl } from "../../helpers/test-server-url";

test("mobile sleep form saves naps today and night sleep across midnight", async (t) => {
  const base = getTestServerUrl();
  assert.equal(base, "http://127.0.0.1:3089");
  assert.equal(process.env.DATABASE_URL, "file:" + resolve("dev_test.db"));
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true,
    timezoneId: "Asia/Shanghai", locale: "zh-CN", serviceWorkers: "block",
  });
  await page.route("**/*", route => new URL(route.request().url()).origin === base
    ? route.continue() : route.abort());
  const username = "test_sleep_" + Date.now();
  const headers = { origin: base };
  const registration = await page.request.post(base + "/api/auth/register", {
    headers, data: { username, password: "test_virtual_password1", displayName: username, relation: "mother" },
  });
  assert.equal(registration.status(), 201);
  const baby = await page.request.post(base + "/api/baby", {
    headers, data: { nickname: "test_baby_sleep", birthDate: "2026-01-01", gender: "female" },
  });
  assert.equal(baby.status(), 201);

  const now = Date.now();
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
  const today = calendar.format(now);
  const yesterday = calendar.format(now - 86400000);
  const manual = calendar.format(now - 2 * 86400000);
  const save = page.getByRole("button", { name: "保存睡眠记录" });
  const date = page.locator("input[type=date]");
  const start = page.getByLabel("入睡时间", { exact: true });
  const end = page.getByLabel("醒来时间", { exact: true });
  const day = page.getByRole("tab", { name: /白天小睡/ });
  const night = page.getByRole("tab", { name: /夜间长觉/ });
  async function openForm() {
    await page.goto(base + "/records/sleep");
    await save.waitFor({ timeout: 45000 });
    assert.equal(await date.inputValue(), yesterday);
  }
  async function submit(type: string, from: string, to: string, button = save) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().includes("/api/records/sleep") && r.request().method() === "POST"),
      button.click(),
    ]);
    assert.equal(response.status(), 201);
    const row = await response.json();
    assert.equal(row.type, type);
    assert.equal(Date.parse(row.startTime), Date.parse(from + ":00+08:00"));
    assert.equal(Date.parse(row.endTime), Date.parse(to + ":00+08:00"));
    await page.waitForURL(base + "/");
    return row.babyId;
  }

  await openForm();
  await day.click();
  assert.equal(await date.inputValue(), today, "new nap must use today's date");
  assert.equal(await start.inputValue(), "");
  assert.equal(await end.inputValue(), "");
  assert.ok(await save.isDisabled());
  await night.click();
  assert.equal(await date.inputValue(), yesterday);
  await date.fill(manual);
  await day.click();
  assert.equal(await date.inputValue(), manual);
  await openForm();
  await day.click();
  await page.getByText(/指定时刻/).click();
  await page.getByLabel("指定入睡时间", { exact: true }).waitFor();
  await start.fill("10:10");
  await end.fill("10:50");
  for (const width of [375, 393, 430, 440]) {
    await page.setViewportSize({ width, height: 956 });
    const boxes = await page.locator("input[type=time],input[type=date]").evaluateAll(inputs =>
      inputs.map(input => {
        const rect = input.getBoundingClientRect();
        const parent = input.parentElement!.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          fits: rect.width > 0 && rect.left >= parent.left - 1 && rect.right <= parent.right + 1
            && input.scrollWidth <= input.clientWidth + 1 };
      }));
    assert.equal(boxes.length, 4);
    for (const box of boxes) assert.ok(box.fits && box.left >= 0 && box.right <= width, JSON.stringify(box));
    assert.equal(boxes[1].left, boxes[2].left);
    assert.equal(boxes[1].right, boxes[2].right);
    assert.ok(boxes[1].bottom <= boxes[2].top);
    t.diagnostic("WebKit layout " + width);
  }
  const babyId = await submit("day", today + "T10:10", today + "T10:50");
  for (const d of [today, yesterday]) {
    const timeline = await page.request.get(base + "/api/records/timeline", { params: { babyId, date: d } });
    assert.equal(timeline.status(), 200);
    const rows: { title: string }[] = await timeline.json();
    assert.equal(rows.filter(row => row.title === "白天小睡").length, d === today ? 1 : 0);
  }
  const nap = page.getByText("白天小睡", { exact: true }).first();
  await nap.waitFor();
  await page.reload();
  await nap.waitFor();
  t.diagnostic("nap saved once today, visible after reload");

  await openForm();
  await submit("night", yesterday + "T21:30", today + "T07:00");
  t.diagnostic("night crosses midnight");
  await openForm();
  await day.click();
  await start.fill("10:30");
  await end.fill("11:00");
  await date.fill(yesterday);
  const dialog = page.getByRole("dialog", { name: "确认补录白天小睡？" });
  let posts = 0;
  page.on("request", r => {
    if (r.url().includes("/api/records/sleep") && r.method() === "POST") posts++;
  });
  await save.click();
  await dialog.waitFor();
  assert.ok((await dialog.innerText()).includes(yesterday));
  assert.ok((await dialog.innerText()).includes("10:30 – 11:00"));
  await dialog.getByRole("button", { name: "取消" }).click();
  assert.equal(await date.inputValue(), yesterday);
  await save.click();
  await dialog.getByRole("button", { name: /改为今天/ }).click();
  assert.equal(await date.inputValue(), today);
  assert.equal(await start.inputValue(), "10:30");
  assert.equal(posts, 0);
  const [conflict] = await Promise.all([
    page.waitForResponse(r => r.url().includes("/api/records/sleep") && r.request().method() === "POST"),
    save.click(),
  ]);
  assert.ok([400, 409].includes(conflict.status()));
  assert.match((await conflict.json()).error, /重叠/);
  await page.getByText(/重叠/).first().waitFor();
  assert.equal(await end.inputValue(), "11:00");
  await start.fill("10:50");
  await submit("day", today + "T10:50", today + "T11:00");
  t.diagnostic("cancel and change date do not write, overlaps blocked, touching intervals allowed");

  await openForm();
  await day.click();
  await date.fill(manual);
  await start.fill("12:30");
  await end.fill("13:00");
  await save.click();
  await dialog.waitFor();
  assert.equal(posts, 2);
  await submit("day", manual + "T12:30", manual + "T13:00",
    dialog.getByRole("button", { name: "仍按 " + manual + " 保存" }));
  assert.equal(posts, 3);
  t.diagnostic("confirmed older nap saved once on selected date");

  await openForm();
  await page.getByText("15分前", { exact: true }).click();
  await page.getByRole("button", { name: "修改", exact: true }).click();
  await page.getByLabel("调整入睡时间", { exact: true }).waitFor();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: /宝宝醒了/ }).click();
  const captured = await Promise.all([date.inputValue(), start.inputValue(), end.inputValue()]);
  assert.ok(captured.every(Boolean));
  await day.click();
  assert.deepEqual(await Promise.all([date.inputValue(), start.inputValue(), end.inputValue()]), captured);
  t.diagnostic("timer timestamps survive type change");
});
