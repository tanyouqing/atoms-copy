import { expect, test } from "@playwright/test";
import { readyTodo, send, waitIdle } from "./helpers";

test("四轮修复都失败 → 回退到上一个通过检查的版本", async ({ page }) => {
  await readyTodo(page);
  await send(page, "改成一个番茄钟 #broken-hard");
  await expect(page.getByText("修复失败，已回退到 v1")).toBeVisible({ timeout: 45_000 });
  await waitIdle(page);
  await expect(page.getByTestId("version-menu")).toHaveText(/v1/);
  await expect(page.getByTestId("version-card").filter({ hasText: "v1" })).toContainText("当前");
  // 时间线标出回退的版本，且它不能被恢复
  await page.getByRole("tab", { name: "版本" }).click();
  const bad = page.locator('[data-testid="timeline-item"]').filter({ hasText: "番茄钟" }).first();
  await expect(bad.getByTestId("timeline-status")).toHaveText("未通过 · 已回退");
  await expect(bad.getByRole("button", { name: /^恢复 v/ })).toBeDisabled();
});
