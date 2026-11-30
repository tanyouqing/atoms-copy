import { expect, test } from "@playwright/test";
import { preview, readyTodo, send, waitIdle } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("手机宽度：分段控件切换对话 / 预览", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /习惯打卡/ }).click();
  await page.waitForURL(/\/p\//);
  await expect(page.getByTestId("agent-card-qa")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("tab", { name: "预览" }).click();
  await expect(preview(page).getByText("每日习惯打卡").first()).toBeVisible();
  await page.getByRole("tab", { name: "对话" }).click();
  await expect(page.getByText("检查通过")).toBeVisible({ timeout: 30_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("手机宽度：版本时间线、改动对比与恢复（不出现横向滚动）", async ({ page }) => {
  const noOverflow = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await readyTodo(page);
  await send(page, "加一个导出按钮");
  await expect(page.getByTestId("version-card").filter({ hasText: "v2" })).toBeVisible();
  await waitIdle(page);

  await page.getByRole("tab", { name: "版本", exact: true }).click();
  await expect(page.getByTestId("timeline-item")).toHaveCount(2);
  await noOverflow();

  const v1 = page.locator('[data-testid="timeline-item"][data-seq="1"]');
  await v1.getByRole("button", { name: "查看 v1 的改动" }).click();
  await expect(page.getByTestId("diff-summary")).toContainText("v2 → v1");
  await expect(page.locator('[data-testid="diff-lines"] [data-diff="del"]').first()).toBeVisible();
  await noOverflow();

  await page.getByRole("tab", { name: "历史" }).click();
  await v1.getByRole("button", { name: "预览 v1" }).click();
  await expect(page.getByTestId("viewing-banner")).toContainText("正在查看 v1");
  await expect(preview(page).getByText("每日习惯打卡").first()).toBeVisible();
  await page.getByTestId("viewing-banner").getByRole("button", { name: "恢复此版本" }).click();
  await page.getByRole("dialog", { name: "恢复到 v1？" }).getByRole("button", { name: "恢复" }).click();
  await expect(page.getByTestId("version-menu")).toHaveText(/v3/);
  await noOverflow();

  await page.reload();
  await page.getByRole("tab", { name: "版本", exact: true }).click();
  await expect(page.locator('[data-testid="timeline-item"][data-seq="3"]')).toContainText("从 v1 恢复");
  await expect(page.locator('[data-testid="timeline-item"][data-seq="3"]')).toContainText("当前");
});
