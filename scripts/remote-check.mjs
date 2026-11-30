#!/usr/bin/env node
/**
 * 线上浏览器验收：用真实 Chromium 打开部署好的站点，按评审的「六项核心行为」走一遍，
 * 每一步截图，并记录控制台报错、失败的网络请求。可以在任何能上网的机器上跑
 * （本机、另一台服务器、GitHub Actions——见 .github/workflows/remote-check.yml）。
 *
 *   node scripts/remote-check.mjs --url https://1.2.3.4            # 快速：只检查首页能否正常打开（不调模型）
 *   node scripts/remote-check.mjs --url https://1.2.3.4 --full     # 完整六项（会真实调用模型 2 次，约几分钱）
 *   可选：--out <目录>（默认 remote-check-output）  --timeout <秒>（单步等待上限，默认 180）
 *
 * 退出码：0 全部通过；1 有步骤失败。结果：<out>/report.md、report.json、各步骤截图。
 * 依赖：playwright（仓库 devDependencies 里已有；单独使用时 npm i playwright && npx playwright install chromium）。
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

const BASE = String(arg("url", process.env.CHECK_URL ?? "")).replace(/\/+$/, "");
const FULL = arg("full", false) === true || process.env.CHECK_FULL === "1";
const OUT = path.resolve(String(arg("out", "remote-check-output")));
const STEP_MS = Number(arg("timeout", 180)) * 1000;
if (!/^https?:\/\//.test(BASE)) {
  console.error("用法：node scripts/remote-check.mjs --url http(s)://<站点地址> [--full]");
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const consoleErrors = [];
const failedRequests = [];
let shotNo = 0;

async function shot(page, name) {
  const file = `${String(++shotNo).padStart(2, "0")}-${name}.png`;
  try {
    await page.screenshot({ path: path.join(OUT, file), fullPage: false });
    return file;
  } catch {
    return undefined;
  }
}

async function step(page, name, fn) {
  const t0 = Date.now();
  process.stdout.write(`… ${name}\n`);
  try {
    const detail = (await fn()) ?? "";
    const file = await shot(page, name);
    results.push({ name, ok: true, ms: Date.now() - t0, detail, screenshot: file });
    console.log(`✔ ${name}（${((Date.now() - t0) / 1000).toFixed(1)}s）${detail ? " " + detail : ""}`);
    return true;
  } catch (e) {
    const file = await shot(page, `${name}-失败`);
    const msg = String(e?.message ?? e).split("\n")[0];
    results.push({ name, ok: false, ms: Date.now() - t0, detail: msg, screenshot: file });
    console.log(`✘ ${name}：${msg}`);
    return false;
  }
}

function watch(page, label) {
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`[${label}] ${m.text().slice(0, 300)}`);
  });
  page.on("pageerror", (e) => consoleErrors.push(`[${label}] pageerror: ${String(e.message).slice(0, 300)}`));
  page.on("requestfailed", (r) => failedRequests.push(`[${label}] ${r.method()} ${r.url()} → ${r.failure()?.errorText ?? "failed"}`));
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("favicon")) failedRequests.push(`[${label}] ${r.request().method()} ${r.url()} → HTTP ${r.status()}`);
  });
}

const browser = await chromium.launch();
const context = await browser.newContext({
  acceptDownloads: true,
  viewport: { width: 1400, height: 900 },
  locale: "zh-CN",
  ignoreHTTPSErrors: false,
});
const page = await context.newPage();
watch(page, "main");
const preview = () => page.frameLocator('iframe[title="应用预览"]');
const idle = async () => {
  await page.getByRole("button", { name: "停止" }).waitFor({ state: "detached", timeout: STEP_MS }).catch(() => {});
  await page.getByLabel("继续描述修改").and(page.locator(":enabled")).waitFor({ timeout: STEP_MS });
};

let env = {};
const homeOk = await step(page, "0-首页打开", async () => {
  const t0 = Date.now();
  const res = await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  if (!res || res.status() !== 200) throw new Error(`首页 HTTP ${res?.status()}`);
  await page.getByRole("heading", { name: "一句话，交付一个能用的应用" }).waitFor({ timeout: 30_000 });
  await page.getByLabel("描述你想要的应用").waitFor({ timeout: 30_000 });
  env = await page.evaluate(() => ({
    isSecureContext: window.isSecureContext,
    cookieEnabled: navigator.cookieEnabled,
    protocol: location.protocol,
    userAgent: navigator.userAgent,
  }));
  const cookies = await context.cookies();
  if (!cookies.some((c) => c.name === "atoms_vid")) throw new Error("没有拿到访客 cookie atoms_vid");
  return `首屏 ${Date.now() - t0}ms，secureContext=${env.isSecureContext}`;
});

if (FULL && homeOk) {
  let projectUrl = "";
  const created = await step(page, "1-生成应用（点示例 → 三个角色 → 预览）", async () => {
    await page.getByRole("button", { name: /习惯打卡/ }).first().click();
    await page.waitForURL(/\/p\/[\w-]+/, { timeout: 30_000 });
    projectUrl = page.url().split("?")[0];
    for (const id of ["pm", "engineer", "qa"]) await page.getByTestId(`agent-card-${id}`).first().waitFor({ timeout: STEP_MS });
    await page.getByText(/检查通过/).first().waitFor({ timeout: STEP_MS });
    await preview().locator("body *").first().waitFor({ timeout: 30_000 });
    await idle();
    return projectUrl;
  });

  if (created) {
    await step(page, "2-追问修改得到 v2", async () => {
      const box = page.getByLabel("继续描述修改");
      await box.fill("把主色改成绿色");
      await box.press("Enter");
      await page.getByTestId("version-card").filter({ hasText: "v2" }).first().waitFor({ timeout: STEP_MS });
      await idle();
    });

    await step(page, "3-刷新后对话与预览恢复", async () => {
      const before = await page.locator("[data-testid^=agent-card-]").count();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("version-card").filter({ hasText: "v2" }).first().waitFor({ timeout: 30_000 });
      const after = await page.locator("[data-testid^=agent-card-]").count();
      if (after !== before) throw new Error(`刷新前 ${before} 张角色卡片，刷新后 ${after} 张`);
      await preview().locator("body *").first().waitFor({ timeout: 30_000 });
      return `角色卡片 ${after} 张`;
    });

    await step(page, "4-版本切换与恢复", async () => {
      await page.getByTestId("version-card").filter({ hasText: "v1" }).first().click();
      await page.getByTestId("viewing-banner").waitFor({ timeout: 15_000 });
      await page.getByTestId("viewing-banner").getByRole("button", { name: "恢复此版本" }).click();
      await page.getByRole("dialog", { name: "恢复到 v1？" }).getByRole("button", { name: "恢复", exact: true }).click();
      await page.getByTestId("system-notice").filter({ hasText: "已恢复到 v1" }).first().waitFor({ timeout: 30_000 });
    });

    await step(page, "5-公开分享（另一个无 cookie 的浏览器打开）", async () => {
      await page.getByRole("button", { name: "分享", exact: true }).click();
      const sw = page.getByRole("switch", { name: "公开访问" });
      if ((await sw.getAttribute("aria-checked")) !== "true") await sw.click();
      const link = await page.getByTestId("share-link").inputValue({ timeout: 15_000 });
      if (!link.startsWith(BASE)) throw new Error(`分享链接 ${link} 与访问地址 ${BASE} 不一致`);
      const guestCtx = await browser.newContext();
      const guest = await guestCtx.newPage();
      watch(guest, "guest");
      const res = await guest.goto(link, { waitUntil: "domcontentloaded" });
      if (!res || res.status() !== 200) throw new Error(`分享页 HTTP ${res?.status()}`);
      await guest.frameLocator("iframe").locator("body *").first().waitFor({ timeout: 30_000 });
      await guest.getByTestId("made-with-badge").waitFor({ timeout: 15_000 });
      await guest.screenshot({ path: path.join(OUT, `${String(++shotNo).padStart(2, "0")}-分享页-访客视角.png`) });
      await guestCtx.close();
      await page.keyboard.press("Escape");
      return link;
    });

    await step(page, "6-下载单文件 HTML", async () => {
      const link = page.getByTestId("download-link");
      const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), link.click()]);
      const file = path.join(OUT, "downloaded.html");
      await dl.saveAs(file);
      const html = fs.readFileSync(file, "utf8");
      if (!/<html/i.test(html)) throw new Error("下载的文件不是 HTML");
      if (html.includes("__ATOMS__")) throw new Error("下载的 HTML 里混入了预览 runtime");
      return `${(html.length / 1024).toFixed(1)} KB`;
    });
  }
}

await browser.close();

const passed = results.filter((r) => r.ok).length;
const lines = [
  `# 线上浏览器验收报告`,
  ``,
  `- 地址：${BASE}`,
  `- 时间：${new Date().toISOString()}`,
  `- 模式：${FULL ? "完整（六项核心行为）" : "快速（只检查首页）"}`,
  `- 浏览器环境：${JSON.stringify(env)}`,
  `- 结果：${passed}/${results.length} 通过`,
  ``,
  `| 步骤 | 结果 | 耗时 | 说明 | 截图 |`,
  `|---|---|---|---|---|`,
  ...results.map((r) => `| ${r.name} | ${r.ok ? "✅" : "❌"} | ${(r.ms / 1000).toFixed(1)}s | ${String(r.detail).replace(/\|/g, "\\|")} | ${r.screenshot ?? ""} |`),
  ``,
  `## 控制台报错（${consoleErrors.length}）`,
  ...(consoleErrors.length ? consoleErrors.slice(0, 50).map((e) => `- ${e}`) : ["无"]),
  ``,
  `## 失败的网络请求（${failedRequests.length}）`,
  ...(failedRequests.length ? failedRequests.slice(0, 50).map((e) => `- ${e}`) : ["无"]),
  ``,
];
fs.writeFileSync(path.join(OUT, "report.md"), lines.join("\n"));
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ base: BASE, full: FULL, env, results, consoleErrors, failedRequests }, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
console.log(`\n${passed}/${results.length} 通过。报告：${path.join(OUT, "report.md")}`);
process.exit(passed === results.length && results.length > 0 ? 0 : 1);
