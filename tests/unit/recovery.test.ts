import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runBuild } from "@/lib/build/client";
import { setDbForTests } from "@/lib/db";
import { createProject, createVersion, getProjectDetail, insertMessage, listMessages, recoverInterruptedTurns, INTERRUPTED_TEXT, upsertVisitor } from "@/lib/db/queries";
import { applyQaResult } from "@/lib/agent/qa-result";
import { resetEnvForTests } from "@/lib/env";

/**
 * 异常恢复（docs/20 §5）：
 * - runner 忙时退避重试、沙箱故障（超时 / OOM / 崩溃）自动重试一次、runner 不可用时降级；
 * - 最终失败回退到上一个可用版本，并在测试员卡片上说明原因；
 * - 服务重启后，被打断的生成不会一直停在"进行中"。
 */

// ---------- 假 runner：按脚本依次返回响应 ----------
type Reply = { status: number; body: unknown };
let replies: Reply[] = [];
let calls = 0;
const server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    calls++;
    const r = replies.shift() ?? { status: 500, body: { error: "no more replies" } };
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(JSON.stringify(r.body));
  });
});
let url = "";
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const sandbox = { kind: "docker", ms: 5, exitCode: 0 };
const okBody = { ok: true, html: "<html></html>", bundleLine: 1, bundleLines: 1, map: { sources: [], lines: [] }, stats: {}, sandbox };
const timeoutBody = { ok: false, infra: true, errors: [{ message: "构建超过 20 秒未完成，已强制停止" }], sandbox: { ...sandbox, timedOut: true, exitCode: 137 } };
const oomBody = { ok: false, infra: true, errors: [{ message: "构建内存超过 512MB 上限，已被终止" }], sandbox: { ...sandbox, oomKilled: true, exitCode: 137 } };
const syntaxBody = { ok: false, errors: [{ file: "App.jsx", line: 2, col: 3, message: "Unexpected ;" }], sandbox };
const job = { files: { "App.jsx": "export default function App(){return null}" }, entry: "App.jsx", shell: "<html>\n/*__ATOMS_BUNDLE__*/\n</html>", jobId: "t" };

function useDocker(fallback: "local" | "off" = "off", runner = url) {
  process.env.BUILD_MODE = "docker";
  process.env.BUILD_RUNNER_URL = runner;
  process.env.BUILD_FALLBACK = fallback;
  resetEnvForTests();
}

beforeEach(() => {
  replies = [];
  calls = 0;
});
afterEach(() => {
  delete process.env.BUILD_MODE;
  delete process.env.BUILD_RUNNER_URL;
  delete process.env.BUILD_FALLBACK;
  resetEnvForTests();
});

describe("构建失败的分类与重试", () => {
  it("沙箱超时：自动重试一次，第二次成功即正常返回", async () => {
    useDocker();
    replies = [{ status: 200, body: timeoutBody }, { status: 200, body: okBody }];
    const r = await runBuild(job);
    expect(r.ok).toBe(true);
    expect(r.sandbox.retries).toBe(1);
    expect(calls).toBe(2);
  });

  it("OOM 连续两次：只重试一次，带 infra 标记返回（不交给模型修）", async () => {
    useDocker();
    replies = [{ status: 200, body: oomBody }, { status: 200, body: oomBody }];
    const r = await runBuild(job);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.infra).toBe(true);
    expect(r.sandbox.retries).toBe(1);
    expect(calls).toBe(2);
  });

  it("源码语法错误：不重试，原样返回给修复流程", async () => {
    useDocker();
    replies = [{ status: 200, body: syntaxBody }];
    const r = await runBuild(job);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.infra).toBeFalsy();
    expect(r.errors[0]).toMatchObject({ line: 2 });
    expect(calls).toBe(1);
  });

  it("runner 忙（503）：退避后重试，记录等待次数", async () => {
    useDocker();
    replies = [{ status: 503, body: { error: "busy" } }, { status: 200, body: okBody }];
    const r = await runBuild(job);
    expect(r.ok).toBe(true);
    expect(r.sandbox.busyWaits).toBe(1);
  }, 10_000);

  it("runner 崩溃（500）且 BUILD_FALLBACK=off：报 BUILD_UNAVAILABLE", async () => {
    useDocker("off");
    replies = [{ status: 500, body: { error: "boom" } }];
    await expect(runBuild(job)).rejects.toMatchObject({ code: "BUILD_UNAVAILABLE" });
  });

  it("runner 不可达且 BUILD_FALLBACK=local：退回本机构建并标出降级", async () => {
    useDocker("local", "http://127.0.0.1:9");
    const r = await runBuild({ ...job, shell: "<!DOCTYPE html><html><body><div id=\"root\"></div><script>\n/*__ATOMS_BUNDLE__*/\n</script></body></html>" });
    expect(r.sandbox.kind).toBe("local");
    expect(r.sandbox.fallback).toBe(true);
    expect(r.ok).toBe(true);
  }, 30_000);
});

// ---------- 数据库部分 ----------
const V = "visitor_recoveryrecovery";
function version(projectId: string, extra: Partial<Parameters<typeof createVersion>[0]> = {}) {
  return createVersion({ projectId, turnId: "t1", label: "初版", source: "free", templateId: null, config: null, html: "<html></html>", plan: null, status: "ok", errors: null, parentVersionId: null, ...extra });
}

describe("最终失败回退到上一个可用版本", () => {
  beforeEach(() => {
    setDbForTests(":memory:");
    upsertVisitor(V);
  });

  it("沙箱故障：测试员卡片说明原因并回退", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    const v1 = version(p.id);
    const v2 = version(p.id, { turnId: "t2", status: "error" });
    insertMessage({ projectId: p.id, turnId: "t2", role: "qa", kind: "qa_report", status: "running", content: "发现 1 个问题", versionId: v2.id });
    const r = applyQaResult({ version: v2, status: "error", errors: [{ type: "static", message: "构建失败：构建超过 20 秒未完成" }], qa: { outcome: "give_up", round: 0, phase: "static", note: "构建沙箱异常（已自动重试一次）" } });
    expect(r.currentVersion?.id).toBe(v1.id);
    expect(r.message?.content).toBe(`构建沙箱异常（已自动重试一次），已回退到 v${v1.seq}，这一版保留在版本列表里`);
    expect(r.message?.meta).toMatchObject({ outcome: "rolled_back" });
  });

  it("没有可用版本时提示重新发送", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    const v1 = version(p.id, { status: "error" });
    insertMessage({ projectId: p.id, turnId: "t1", role: "qa", kind: "qa_report", status: "running", content: "", versionId: v1.id });
    const r = applyQaResult({ version: v1, status: "error", errors: [], qa: { outcome: "give_up", round: 0, note: "构建沙箱异常（已自动重试一次）" } });
    expect(r.currentVersion).toBeNull();
    expect(r.message?.content).toMatch(/没有生成可用版本/);
    expect(r.message?.meta).toMatchObject({ outcome: "failed" });
  });
});

describe("服务重启后清理被打断的生成", () => {
  beforeEach(() => {
    setDbForTests(":memory:");
    upsertVisitor(V);
  });

  it("running 消息置为 error，并补一条可重试的系统消息；pending 版本的运行检查保持不动", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    const v1 = version(p.id, { status: "pending" });
    // 上一轮：版本已交付，浏览器端运行检查还没回报（刷新后由浏览器继续）
    const qaPending = insertMessage({ projectId: p.id, turnId: "t1", role: "qa", kind: "qa_report", status: "running", content: "正在检查运行情况…", versionId: v1.id });
    // 这一轮：工程师写到一半服务重启
    insertMessage({ projectId: p.id, turnId: "t2", role: "user", kind: "user", status: "done", content: "加个按钮" });
    insertMessage({ projectId: p.id, turnId: "t2", role: "pm", kind: "pm_plan", status: "done", content: "好的" });
    const eng = insertMessage({ projectId: p.id, turnId: "t2", role: "engineer", kind: "engineer_code", status: "running", content: "正在编写代码…" });

    expect(recoverInterruptedTurns()).toBe(1);
    const msgs = listMessages(p.id);
    expect(msgs.find((m) => m.id === eng.id)?.status).toBe("error");
    expect(msgs.find((m) => m.id === qaPending.id)?.status).toBe("running");
    const last = msgs.at(-1);
    expect(last).toMatchObject({ role: "system", kind: "error", content: INTERRUPTED_TEXT, turnId: "t2" });
    expect(last?.meta).toMatchObject({ code: "INTERRUPTED", retryable: true });
    // 幂等：再跑一次没有可处理的
    expect(recoverInterruptedTurns()).toBe(0);
  });

  it("打开项目时（没有进行中的生成）顺手清理；有进行中的生成时不动", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    const m = insertMessage({ projectId: p.id, turnId: "t1", role: "pm", kind: "pm_plan", status: "running", content: "正在分析需求…" });
    getProjectDetail(p.id, V, true);
    expect(listMessages(p.id).find((x) => x.id === m.id)?.status).toBe("running");
    const d = getProjectDetail(p.id, V, false);
    expect(d?.messages.find((x) => x.id === m.id)?.status).toBe("error");
    expect(d?.messages.at(-1)?.content).toBe(INTERRUPTED_TEXT);
  });
});
