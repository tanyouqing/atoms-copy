#!/usr/bin/env node
/**
 * 线上冒烟测试：用真实 Chromium 打开部署好的站点，从首页输入需求，真实调用模型生成两个应用
 * （2048 小游戏、待办清单），每个应用验证六项核心行为：
 *
 *   1 生成：首页输入需求 → 三个角色卡片 → 首个版本通过检查（通常是 v1，自动修复过会多出版本），且在 Docker 构建沙箱里构建
 *   2 实时预览：沙箱 iframe（不含 allow-same-origin）渲染出应用
 *   3 交互：2048 有开始页就先点开始，再用方向键移动棋盘；待办添加一条任务
 *   4 刷新持久化：刷新后对话卡片、当前版本、应用里的数据都还在
 *   5 追问修改：再说一句话得到新版本（通常 v2），预览里能看到改动
 *   6 版本恢复：版本时间线 → 恢复首个版本（确认）→ 生成新版本（通常 v3），改动消失，修改版仍在历史里，刷新后不变
 *
 * 每个应用调用模型 2 轮（生成 + 追问），整次约 4 轮，DeepSeek Flash 下约几分钱。
 * 由 .github/workflows/live-smoke.yml 定时 / 手动运行，不参与 PR 门禁。
 *
 *   node scripts/live-smoke.mjs --url https://118.196.109.22
 *   可选：--apps 2048,todo（默认两个都跑）  --out <目录>（默认 live-smoke-output）  --timeout <秒>（每轮生成等待上限，默认 300）
 *
 * 退出码：0 全部通过；1 有步骤失败；2 参数错误。结果：<out>/report.md、report.json、各步骤截图。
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

const BASE = String(arg("url", process.env.SMOKE_URL ?? "")).replace(/\/+$/, "");
const OUT = path.resolve(String(arg("out", "live-smoke-output")));
const TURN_MS = Number(arg("timeout", 300)) * 1000;
const ONLY = String(arg("apps", process.env.SMOKE_APPS || "2048,todo")).split(/[,\s]+/).filter(Boolean);
// 只用于在本地 LLM_MOCK=1 的开发服务上演练脚本本身：不要求真实模型和 Docker 沙箱，追问可换成 mock 认识的话
const DRY = process.env.SMOKE_ALLOW_MOCK === "1";
if (!/^https?:\/\//.test(BASE)) {
  console.error("用法：node scripts/live-smoke.mjs --url http(s)://<站点地址> [--apps 2048,todo]");
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const consoleErrors = [];
const failedRequests = [];
let shotNo = 0;

/* ---------------- 报告与截图 ---------------- */

async function shot(page, name) {
  const file = `${String(++shotNo).padStart(2, "0")}-${name.replace(/[^\w一-龥-]+/g, "_")}.png`;
  try {
    await page.screenshot({ path: path.join(OUT, file) });
    return file;
  } catch {
    return undefined;
  }
}

async function step(page, app, name, fn) {
  const t0 = Date.now();
  const label = `[${app}] ${name}`;
  console.log(`… ${label}`);
  try {
    const detail = (await fn()) ?? "";
    const file = await shot(page, `${app}-${name}`);
    results.push({ app, name, ok: true, ms: Date.now() - t0, detail, screenshot: file });
    console.log(`✔ ${label}（${((Date.now() - t0) / 1000).toFixed(1)}s）${detail ? " " + detail : ""}`);
    return true;
  } catch (e) {
    const file = await shot(page, `${app}-${name}-失败`);
    const msg = String(e?.message ?? e).split("\n")[0].slice(0, 300);
    results.push({ app, name, ok: false, ms: Date.now() - t0, detail: msg, screenshot: file });
    console.log(`✘ ${label}：${msg}`);
    return false;
  }
}

function skip(app, name, why) {
  results.push({ app, name, ok: false, skipped: true, ms: 0, detail: why });
  console.log(`- [${app}] ${name}：${why}`);
}

function watch(page, label) {
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(`[${label}] ${m.text().slice(0, 300)}`);
  });
  page.on("pageerror", (e) => consoleErrors.push(`[${label}] pageerror: ${String(e.message).slice(0, 300)}`));
  page.on("requestfailed", (r) => {
    // 离开页面时被取消的 SSE / 预取请求不算失败
    const err = r.failure()?.errorText ?? "failed";
    if (!/ERR_ABORTED/.test(err)) failedRequests.push(`[${label}] ${r.method()} ${r.url()} → ${err}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("favicon")) failedRequests.push(`[${label}] ${r.request().method()} ${r.url()} → HTTP ${r.status()}`);
  });
}

/* ---------------- 工作台辅助 ---------------- */

const frame = (page) => page.frameLocator('iframe[title="应用预览"]');
const previewText = (page) => frame(page).locator("body").innerText({ timeout: 30_000 });
const numbers = (text) => (text.match(/\d+/g) ?? []).join(",");

async function detail(page, id) {
  const res = await page.request.get(`${BASE}/api/projects/${id}`);
  if (!res.ok()) throw new Error(`GET /api/projects/${id} → HTTP ${res.status()}`);
  return res.json();
}

/**
 * 等这一轮生成结束：出现比 prevSeq 更新的版本并通过检查（自动修复会多出 fix 版本，所以不假设具体序号）。
 * 未通过 / 回退要连续几次轮询都成立才判失败，避免把自动修复轮次之间的空档当成结束。
 */
async function waitTurn(page, id, prevSeq) {
  const deadline = Date.now() + TURN_MS;
  let last;
  let badPolls = 0;
  let done = false;
  while (Date.now() < deadline) {
    last = await detail(page, id).catch(() => last);
    const cur = last?.currentVersion;
    const settled = last && !last.busy && !last.versions.some((v) => v.status === "pending");
    if (settled && cur && cur.seq > prevSeq && cur.status === "ok") {
      done = true;
      break;
    }
    const newest = last?.versions.reduce((a, v) => (v.seq > (a?.seq ?? 0) ? v : a), null);
    badPolls = settled && newest && newest.seq > prevSeq && newest.status === "error" ? badPolls + 1 : 0;
    if (badPolls >= 4) throw new Error(`v${newest.seq} 未通过检查（qaOutcome=${newest.qaOutcome ?? "?"}），当前版本 v${cur?.seq ?? "-"}`);
    await sleep(2_000);
  }
  const cur = last?.currentVersion;
  if (!done) throw new Error(`${TURN_MS / 1000}s 内没有得到通过检查的新版本（当前 v${cur?.seq ?? "-"} ${cur?.status ?? ""}，busy=${last?.busy}）`);
  // 界面也回到空闲：停止按钮消失、输入框可用
  await page.getByRole("button", { name: "停止" }).waitFor({ state: "detached", timeout: 60_000 });
  await page.getByLabel("继续描述修改").and(page.locator(":enabled")).waitFor({ timeout: 60_000 });
  return last;
}

const versionMenu = (page, seq) => page.getByTestId("version-menu").filter({ hasText: new RegExp(`v${seq}(?!\\d)`) });

function buildInfo(v) {
  const sb = v.build?.sandbox;
  if (!sb) return "无构建信息";
  if (!DRY && (sb.kind !== "docker" || sb.fallback)) throw new Error(`没有在 Docker 沙箱里构建：${JSON.stringify(sb).slice(0, 200)}`);
  return `${sb.kind === "docker" ? "Docker 沙箱" : "本机进程"}构建${v.build?.stats?.ms ? ` ${v.build.stats.ms}ms` : ""}`;
}

/** 填写直到提交按钮可点（水合前填的字会被 React 重置），最多 60 秒。 */
async function fillUntilEnabled(box, button, text) {
  const deadline = Date.now() + 60_000;
  while (!(await button.isEnabled().catch(() => false))) {
    if (Date.now() > deadline) throw new Error("60 秒内提交按钮一直不可点（页面可能没有完成加载）");
    if ((await box.inputValue().catch(() => "")) !== text) await box.fill(text).catch(() => {});
    await sleep(1_000);
  }
}

async function sendFollowUp(page, text) {
  // 刷新后输入框可能还没水合，先填的字会被重置：确认"发送"可点再提交
  const box = page.getByLabel("继续描述修改");
  const go = page.getByRole("button", { name: "发送" });
  await fillUntilEnabled(box, go, text);
  await go.click({ timeout: 10_000 });
  // 确认已经发出：输入框被清空（mock 下一轮可能快到看不到"停止"按钮）
  await page.waitForFunction(() => !document.querySelector('textarea[aria-label="继续描述修改"]')?.value, null, { timeout: 30_000 });
}

/* ---------------- 两个应用 ---------------- */

const APPS = {
  2048: {
    prompt: "做一个 2048 小游戏：4×4 棋盘，用键盘方向键移动和合并方块，显示当前分数和最高分；棋盘和分数保存在本地，刷新页面后接着玩。",
    /** 棋盘快照：模板版用 data-tile（含空格子，位置精确）；自由生成的版本退回到预览里的全部数字。 */
    async board(page) {
      const tiles = frame(page).locator("[data-tile]");
      if ((await tiles.count()) >= 9) return (await tiles.evaluateAll((els) => els.map((e) => e.getAttribute("data-tile") || "0"))).join(",");
      return numbers(await previewText(page));
    },
    hasTiles: (board) => board.split(",").some((v) => /^(2|4|8|16)$/.test(v)),
    async ready(page) {
      // 小游戏模板（和不少自由生成的版本）先显示规则页，要点"开始游戏"才出现棋盘，真人也是这么玩的
      // 判断依据是"还没有棋盘格子"而不是"没有数字"：规则页上的文字也可能带数字
      let started = "";
      const start = frame(page).getByRole("button", { name: /开始|新游戏|再来一局|Start|New game|Play/i }).first();
      if ((await frame(page).locator("[data-tile]").count()) < 9 && (await start.count())) {
        started = `点了「${(await start.innerText()).trim()}」，`;
        await start.click();
        await frame(page).locator("[data-tile]").first().waitFor({ timeout: 5_000 }).catch(() => {});
        await sleep(500);
      }
      const board = await this.board(page);
      if (!this.hasTiles(board)) throw new Error(`预览里没找到 2048 方块：${(await previewText(page)).replace(/\s+/g, " ").slice(0, 120)}`);
      return `${started}棋盘 ${board}`;
    },
    async interact(page) {
      // 键盘焦点放进预览：点 iframe 左上角的空白处（不点按钮，避免误触）
      await frame(page).locator("body").click({ position: { x: 4, y: 4 }, timeout: 5_000 }).catch(() => {});
      const before = await this.board(page);
      for (const key of ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]) {
        await page.keyboard.press(key);
        await sleep(250);
      }
      const after = await this.board(page);
      if (after === before) throw new Error(`按了 8 次方向键，棋盘没有变化（${before}）`);
      this.state = after;
      return `棋盘 ${before} → ${after}`;
    },
    async persisted(page) {
      await frame(page).locator("body *").first().waitFor({ timeout: 30_000 });
      await sleep(1_000);
      const now = await this.board(page);
      if (now !== this.state) throw new Error(`刷新前棋盘 ${this.state}，刷新后 ${now}`);
      return `棋盘 ${now}`;
    },
  },
  todo: {
    prompt: "做一个待办清单应用：可以添加任务、勾选完成、删除任务，显示剩余未完成数量，数据保存在本地。",
    item: `冒烟测试任务 ${new Date().toISOString().slice(5, 16).replace("T", " ")}`,
    async ready(page) {
      await frame(page).getByRole("textbox").first().waitFor({ timeout: 30_000 });
      return "有输入框";
    },
    async interact(page) {
      const app = frame(page);
      const box = app.getByRole("textbox").first();
      await box.fill(this.item);
      await box.press("Enter");
      const added = app.getByText(this.item, { exact: false }).first();
      const ok = await added.waitFor({ timeout: 3_000 }).then(() => true, () => false);
      if (!ok) {
        await app.getByRole("button", { name: /添加|新增|新建|增加|加入|Add|^\+$|^＋$/i }).first().click();
        await added.waitFor({ timeout: 10_000 });
      }
      return `已添加「${this.item}」`;
    },
    async persisted(page) {
      await frame(page).getByText(this.item, { exact: false }).first().waitFor({ timeout: 30_000 });
      return `「${this.item}」还在`;
    },
  },
};

const EDIT_MARK = process.env.SMOKE_EDIT_MARK || "线上冒烟 v2";
const EDIT_PROMPT = process.env.SMOKE_EDIT_PROMPT || `在应用标题正下方加一行小字，内容是「${EDIT_MARK}」，其他功能和数据都不要变。`;

/* ---------------- 主流程 ---------------- */

const browser = await chromium.launch();
let health = null;

async function preflight() {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const ok = await step(page, "站点", "0 首页与健康检查", async () => {
    const res = await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    if (!res || res.status() !== 200) throw new Error(`首页 HTTP ${res?.status()}`);
    await page.getByLabel("描述你想要的应用").waitFor({ timeout: 30_000 });
    const h = await page.request.get(`${BASE}/api/health`);
    health = await h.json();
    if (!health.ok) throw new Error(`/api/health 不健康：${JSON.stringify(health).slice(0, 200)}`);
    if (health.mock && !DRY) throw new Error("线上处于 LLM_MOCK 模式，冒烟测试需要真实模型");
    const runner = health.build?.runner;
    if (!DRY && (health.build?.mode !== "docker" || !runner?.ok)) throw new Error(`构建沙箱不可用：${JSON.stringify(health.build).slice(0, 200)}`);
    const secure = await page.evaluate(() => window.isSecureContext);
    return `模型 ${health.model}，构建 ${health.build.mode} / Docker API ${runner?.dockerApi ?? "-"}，secureContext=${secure}`;
  });
  await ctx.close();
  return ok;
}

async function runApp(key) {
  const spec = APPS[key];
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  watch(page, key);
  let id = "";
  let genSeq = 0;
  let editSeq = 0;
  const names = ["1 生成", "2 实时预览", "3 交互", "4 刷新持久化", "5 追问修改", "6 版本恢复"];

  const generated = await step(page, key, names[0], async () => {
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    // 首屏可能还没完成水合，先填的字会被重置：确认"开始生成"可点再提交
    // 线上从海外打开时 JS 下载慢，水合可能要十几秒。输入框在水合后会自动获得焦点，以此为信号；
    // 之后仍按"开始生成"是否可点重试填写，直到 60 秒。
    const box = page.getByLabel("描述你想要的应用");
    const go = page.getByRole("button", { name: "开始生成" });
    await page
      .waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "描述你想要的应用", null, { timeout: 60_000 })
      .catch(() => {});
    await fillUntilEnabled(box, go, spec.prompt);
    await go.click({ timeout: 10_000 });
    await page.waitForURL(/\/p\/[\w-]+/, { timeout: 60_000 });
    id = new URL(page.url()).pathname.split("/").pop();
    for (const r of ["pm", "engineer", "qa"]) await page.getByTestId(`agent-card-${r}`).first().waitFor({ timeout: TURN_MS });
    const d = await waitTurn(page, id, 0);
    const v = d.currentVersion;
    genSeq = v.seq;
    return `项目 ${id}，v${v.seq}，${v.templateId ? `模板 ${v.templateId}` : "自由生成"}（${v.source}），${buildInfo(v)}${v.qaOutcome === "fixed" ? "，测试员自动修复后通过" : ""}`;
  });
  if (!generated) {
    names.slice(1).forEach((n) => skip(key, n, "生成失败，跳过"));
    await ctx.close();
    return;
  }

  await step(page, key, names[1], async () => {
    const iframe = page.locator('iframe[title="应用预览"]');
    const sandbox = (await iframe.getAttribute("sandbox")) ?? "";
    if (!sandbox.includes("allow-scripts") || sandbox.includes("allow-same-origin")) throw new Error(`iframe sandbox 不符合要求：「${sandbox}」`);
    await frame(page).locator("body *").first().waitFor({ timeout: 30_000 });
    return `${await spec.ready(page)}；sandbox 不含 allow-same-origin`;
  });

  const interacted = await step(page, key, names[2], () => spec.interact(page));

  await step(page, key, names[3], async () => {
    const cards = await page.locator("[data-testid^=agent-card-]").count();
    const storeKey = `atoms:data:${id}`;
    const data = await page.evaluate((k) => localStorage.getItem(k), storeKey);
    await page.reload({ waitUntil: "domcontentloaded" });
    await versionMenu(page, genSeq).waitFor({ timeout: 30_000 });
    const after = await page.locator("[data-testid^=agent-card-]").count();
    if (after !== cards) throw new Error(`刷新前 ${cards} 张角色卡片，刷新后 ${after} 张`);
    if (!interacted) return `对话 ${after} 张卡片（交互失败，未检查应用数据）`;
    if (!data || data === "{}") throw new Error("应用没有把数据写进本地存储");
    return `对话 ${after} 张卡片，${await spec.persisted(page)}`;
  });

  const edited = await step(page, key, names[4], async () => {
    await sendFollowUp(page, EDIT_PROMPT);
    const d = await waitTurn(page, id, genSeq);
    editSeq = d.currentVersion.seq;
    await page.getByRole("tab", { name: "预览" }).click();
    const shown = await frame(page).getByText(EDIT_MARK).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (!shown) throw new Error(`得到 v${editSeq}，但预览里没有出现「${EDIT_MARK}」`);
    return `v${editSeq}（${d.currentVersion.source}），预览出现「${EDIT_MARK}」，${buildInfo(d.currentVersion)}`;
  });

  if (!edited) {
    skip(key, names[5], "追问修改失败，跳过");
  } else {
    await step(page, key, names[5], async () => {
      const target = genSeq;
      const next = editSeq + 1;
      await page.getByRole("tab", { name: "版本" }).click();
      const item = page.locator(`[data-testid="timeline-item"][data-seq="${target}"]`);
      await item.getByRole("button", { name: `恢复 v${target}` }).click();
      const dialog = page.getByRole("dialog", { name: `恢复到 v${target}？` });
      await dialog.getByText("不会丢失").first().waitFor({ timeout: 10_000 });
      await dialog.getByRole("button", { name: "恢复", exact: true }).click();
      await page.getByTestId("system-notice").filter({ hasText: `已恢复到 v${target}（新版本 v${next}` }).first().waitFor({ timeout: 30_000 });
      await page.getByRole("tab", { name: "预览" }).click();
      await frame(page).locator("body *").first().waitFor({ timeout: 30_000 });
      await sleep(500);
      if ((await previewText(page)).includes(EDIT_MARK)) throw new Error(`恢复到 v${target} 后预览里仍有「${EDIT_MARK}」`);
      await page.reload({ waitUntil: "domcontentloaded" });
      await versionMenu(page, next).waitFor({ timeout: 30_000 });
      const d = await detail(page, id);
      const cur = d.currentVersion;
      const fromId = d.versions.find((v) => v.seq === target)?.id;
      if (cur.seq !== next || cur.source !== "restore" || cur.restoredFromId !== fromId) throw new Error(`恢复结果不对：当前 v${cur.seq} source=${cur.source}`);
      if (!d.versions.some((v) => v.seq === editSeq)) throw new Error(`恢复后 v${editSeq} 不见了`);
      return `恢复生成 v${next}（来自 v${target}），v${editSeq} 仍在历史里，刷新后仍是 v${next}`;
    });
  }
  await ctx.close();
}

const t0 = Date.now();
if (await preflight()) {
  for (const key of ONLY) {
    if (!APPS[key]) {
      console.error(`未知应用：${key}（可选 ${Object.keys(APPS).join(", ")}）`);
      process.exit(2);
    }
    await runApp(key);
  }
}
await browser.close();

/* ---------------- 报告 ---------------- */

const passed = results.filter((r) => r.ok).length;
const allOk = results.length > 0 && passed === results.length;
const lines = [
  `# 线上冒烟测试 ${allOk ? "✅ 全部通过" : "❌ 有失败"}`,
  ``,
  `- 地址：${BASE}`,
  `- 时间：${new Date().toISOString()}（总耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s）`,
  `- 应用：${ONLY.join("、")}；每个应用六项核心行为：生成、实时预览、交互、刷新持久化、追问修改、版本恢复`,
  `- 站点：${health ? `模型 ${health.model}，构建 ${health.build?.mode} / Docker API ${health.build?.runner?.dockerApi ?? "?"}` : "未知"}`,
  `- 结果：${passed}/${results.length} 通过`,
  ``,
  `| 应用 | 步骤 | 结果 | 耗时 | 说明 | 截图 |`,
  `|---|---|---|---|---|---|`,
  ...results.map((r) => `| ${r.app} | ${r.name} | ${r.ok ? "✅" : r.skipped ? "⏭️" : "❌"} | ${(r.ms / 1000).toFixed(1)}s | ${String(r.detail).replace(/\|/g, "\\|").replace(/\n/g, " ")} | ${r.screenshot ?? ""} |`),
  ``,
  `## 控制台报错（${consoleErrors.length}）`,
  ...(consoleErrors.length ? consoleErrors.slice(0, 40).map((e) => `- ${e}`) : ["无"]),
  ``,
  `## 失败的网络请求（${failedRequests.length}）`,
  ...(failedRequests.length ? failedRequests.slice(0, 40).map((e) => `- ${e}`) : ["无"]),
  ``,
];
fs.writeFileSync(path.join(OUT, "report.md"), lines.join("\n"));
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ base: BASE, apps: ONLY, health, results, consoleErrors, failedRequests }, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
console.log(`\n${passed}/${results.length} 通过。报告：${path.join(OUT, "report.md")}`);
process.exit(allOk ? 0 : 1);
