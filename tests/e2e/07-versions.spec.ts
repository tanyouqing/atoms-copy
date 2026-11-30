import { expect, type Page } from "@playwright/test";
import { test } from "@playwright/test";
import { preview, readyTodo, send, waitIdle } from "./helpers";

const item = (page: Page, seq: number) => page.locator(`[data-testid="timeline-item"][data-seq="${seq}"]`);

async function openHistory(page: Page) {
  await page.getByRole("tab", { name: "版本" }).click();
  await expect(page.getByTestId("version-timeline")).toBeVisible();
}

test("版本恢复完整流程：时间线 → 预览旧版 → 查看改动 → 确认恢复（生成新版本）→ 刷新仍在 → 撤销恢复", async ({ page }) => {
  await readyTodo(page);
  await send(page, "加一个导出按钮");
  await expect(page.getByTestId("version-card").filter({ hasText: "v2" })).toBeVisible();
  await waitIdle(page);

  // 1. 时间线：每个版本有时间、需求原话、状态
  await openHistory(page);
  await expect(page.getByTestId("timeline-item")).toHaveCount(2);
  await expect(item(page, 2)).toContainText("加一个导出按钮");
  await expect(item(page, 2)).toContainText("当前");
  await expect(item(page, 2).getByTestId("timeline-status")).toHaveText("检查通过");
  await expect(item(page, 1)).toContainText("做一个每日习惯打卡应用");
  await expect(item(page, 1)).toContainText(/\d{2}-\d{2} \d{2}:\d{2}/);

  // 2. 预览旧版本：只读，当前版本不变
  await item(page, 1).getByRole("button", { name: "预览 v1" }).click();
  await expect(page.getByTestId("viewing-banner")).toContainText("正在查看 v1");
  await expect(page.getByTestId("viewing-banner")).toContainText("当前仍是 v2");
  await expect(preview(page).getByText("每日习惯打卡").first()).toBeVisible();
  await expect(preview(page).getByRole("button", { name: "导出" })).toHaveCount(0);
  await expect(page.getByTestId("version-card").filter({ hasText: "v2" })).toContainText("当前");

  // 3. 查看改动：默认与当前版本对比，有摘要和逐行 diff
  await page.getByTestId("viewing-banner").getByRole("button", { name: "查看改动" }).click();
  await expect(page.getByTestId("diff-summary")).toContainText("v2 → v1");
  await expect(page.getByTestId("diff-summary")).toContainText(/代码 \+\d+ \/ −\d+ 行/);
  // v1 没有导出按钮：相对当前 v2 是删除行
  await expect(page.locator('[data-testid="diff-lines"] [data-diff="del"]').filter({ hasText: "导出" }).first()).toBeVisible();
  // v1 是第一个版本，没有上一版可比
  await expect(page.getByRole("tab", { name: /本版改动/ })).toBeDisabled();

  // 4. 恢复需要确认；取消不会有任何变化
  await page.getByTestId("viewing-banner").getByRole("button", { name: "恢复此版本" }).click();
  const dialog = page.getByRole("dialog", { name: "恢复到 v1？" });
  await expect(dialog).toContainText("当前的 v2 不会丢失");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByTestId("viewing-banner")).toBeVisible();
  await page.getByTestId("viewing-banner").getByRole("button", { name: "恢复此版本" }).click();
  await page.getByRole("dialog", { name: "恢复到 v1？" }).getByRole("button", { name: "恢复" }).click();

  // 5. 恢复 = 新建 v3（内容来自 v1），v2 仍在历史里
  await expect(page.getByTestId("system-notice").filter({ hasText: "已恢复到 v1（新版本 v3" })).toBeVisible();
  await expect(page.getByTestId("viewing-banner")).toHaveCount(0);
  await expect(page.getByTestId("version-menu")).toHaveText(/v3/);
  await expect(page.getByTestId("version-card").filter({ hasText: "恢复 v1" })).toContainText("当前");
  await expect(preview(page).getByText("每日习惯打卡").first()).toBeVisible();
  await expect(preview(page).getByRole("button", { name: "导出" })).toHaveCount(0);
  await openHistory(page);
  await expect(page.getByTestId("timeline-item")).toHaveCount(3);
  await expect(item(page, 3)).toContainText("从 v1 恢复");
  await expect(item(page, 3)).toContainText("当前");

  // 6. 刷新后结果仍在
  await page.reload();
  await expect(page.getByTestId("version-menu")).toHaveText(/v3/);
  await expect(page.getByTestId("system-notice").filter({ hasText: "已恢复到 v1" })).toBeVisible();
  await openHistory(page);
  await expect(item(page, 3)).toContainText("当前");
  await expect(item(page, 2)).toBeVisible();

  // 7. 恢复出的 v3："本版改动"相对恢复前的 v2
  await item(page, 3).getByRole("button", { name: "查看 v3 的改动" }).click();
  await expect(page.getByTestId("diff-summary")).toContainText("v2 → v3");
  await expect(page.getByTestId("diff-summary")).toContainText("从 v1 恢复");
  await expect(page.locator('[data-testid="diff-lines"] [data-diff="del"]').filter({ hasText: "导出" }).first()).toBeVisible();
  await page.getByRole("tab", { name: "版本" }).click();

  // 8. 撤销恢复：把 v2 恢复回来 → v4
  await item(page, 2).getByRole("button", { name: "恢复 v2" }).click();
  await page.getByRole("dialog", { name: "恢复到 v2？" }).getByRole("button", { name: "恢复" }).click();
  await expect(page.getByTestId("system-notice").filter({ hasText: "已恢复到 v2（新版本 v4" })).toBeVisible();
  await expect(page.getByTestId("version-menu")).toHaveText(/v4/);
  await page.getByRole("tab", { name: "预览" }).click();
  await expect(preview(page).getByRole("button", { name: "导出" })).toBeVisible();
});

test("当前版本不能恢复；接口拒绝恢复未通过检查的版本", async ({ page }) => {
  const id = await readyTodo(page);
  await openHistory(page);
  await expect(item(page, 1).getByRole("button", { name: "恢复 v1" })).toHaveCount(0);
  const detail = (await (await page.request.get(`/api/projects/${id}`)).json()) as { currentVersion: { id: string } };
  const res = await page.request.post(`/api/projects/${id}/restore`, { data: { versionId: detail.currentVersion.id } });
  expect(res.status()).toBe(400);
  const other = await page.request.post(`/api/projects/${id}/restore`, { data: { versionId: "nope" } });
  expect(other.status()).toBe(404);
});
