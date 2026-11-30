import { expect, test } from "@playwright/test";
import { preview, readyTodo, send } from "./helpers";

/**
 * 回归：修改后的版本引用了一张一直加载不完的外部图片（国内访问被墙 / 很慢的图床很常见）。
 * 页面早已渲染、可以点击，但 window load 事件迟迟不来。以前就绪信号挂在 load 上，
 * 测试员等满 25 秒判"页面加载超时"，让工程师再修一轮。现在应在页面渲染后就判通过。
 */
test("修改后外部图片一直加载不完：页面渲染后测试员直接判通过，不再让工程师修", async ({ page }) => {
  await readyTodo(page);
  // 不 fulfill 也不 continue：请求一直挂着，iframe 的 load 事件永远不会触发
  await page.route("**/images.slow-cdn.invalid/**", () => {});
  await send(page, "在左下角加一张封面图");
  const v2 = page.getByTestId("version-card").filter({ hasText: "v2" });
  await expect(v2).toBeVisible({ timeout: 30_000 });
  await expect(preview(page).locator("#atoms-cover")).toBeAttached();
  // 25 秒是超时阈值；这里要求远早于它给出结论
  await expect(page.getByText("检查通过")).toHaveCount(2, { timeout: 12_000 });
  await expect(page.getByText(/页面加载超时/)).toHaveCount(0);
  await expect(page.getByTestId("version-card").filter({ hasText: "v3" })).toHaveCount(0);
});
