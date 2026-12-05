import { expect, test } from "@playwright/test";

const MAJORS = ["ut-austin/2026-28/ut-cs-bs", "ut-austin/2026-28/ut-math-bs", "tamu/2026-27/tamu-daen-bs"];

for (const major of MAJORS) {
  test(`fill remaining on an empty ${major} plan, then undo`, async ({ page }) => {
    await page.goto(`/plan/${major}?start=empty`);
    await expect(page.locator("[data-ready]")).toBeVisible();
    const before = await page.locator(".stop").count();

    await page.getByText("Fill remaining ▾").click();
    await page.getByRole("button", { name: "Fill my remaining semesters" }).click();

    await expect(page.getByRole("status").filter({ hasText: "Filled your remaining semesters" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".stop", { hasText: "suggested" }).first()).toBeVisible();
    // every requirement has a spot and the plan finishes on time
    await expect(page.getByText(/slips|OPEN/).first()).toHaveCount(0);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".stop", { hasText: "suggested" })).toHaveCount(0);
    await expect(page.locator(".stop")).toHaveCount(before);
  });
}

test("says why when the load is too low, and changes nothing", async ({ page }) => {
  await page.goto("/plan/ut-austin/2026-28/ut-cs-bs?start=empty");
  await expect(page.locator("[data-ready]")).toBeVisible();
  const before = await page.locator(".stop").count();
  await page.getByText("Fill remaining ▾").click();
  await page.getByRole("combobox").filter({ hasText: "17" }).selectOption("12");
  await page.getByRole("button", { name: "Fill my remaining semesters" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Add a semester or raise the load/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".stop")).toHaveCount(before);
});

test("solve time on a 4x slower CPU", async ({ page, browserName }, info) => {
  test.skip(browserName !== "chromium" || info.project.name !== "desktop");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.goto("/plan/ut-austin/2026-28/ut-cs-bs?start=empty");
  await expect(page.locator("[data-ready]")).toBeVisible();
  await page.waitForTimeout(6000); // let the idle prefetch finish, as it would for a reading student
  await page.getByText("Fill remaining ▾").click();
  const t0 = Date.now();
  await page.getByRole("button", { name: "Fill my remaining semesters" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Filled" })).toBeVisible({ timeout: 60_000 });
  const ms = Date.now() - t0;
  info.annotations.push({ type: "fill-ms-4x", description: String(ms) });
  console.log(`fill click-to-result at 4x CPU: ${ms} ms`);
  expect(ms).toBeLessThan(5000);
});

test("says so when the solver can't load, and changes nothing", async ({ page, context }) => {
  await context.route("**/api/fill-pack/**", (r) => r.fulfill({ status: 500, body: "{}" }));
  await page.goto("/plan/ut-austin/2026-28/ut-cs-bs?start=empty");
  await expect(page.locator("[data-ready]")).toBeVisible();
  const before = await page.locator(".stop").count();
  await page.getByText("Fill remaining ▾").click();
  await page.getByRole("button", { name: "Fill my remaining semesters" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Couldn't load the planner's solver/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".stop")).toHaveCount(before);
});

test("screenshots for review", async ({ page }, info) => {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/plan/ut-austin/2026-28/ut-cs-bs?start=empty");
    await expect(page.locator("[data-ready]")).toBeVisible();
    await page.getByText("Fill remaining ▾").click();
    await page.screenshot({ path: `test-results/fill-review/${info.project.name}-${scheme}-popover.png` });
    await page.getByRole("button", { name: "Fill my remaining semesters" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Filled" })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: `test-results/fill-review/${info.project.name}-${scheme}-filled.png` });
  }
});
