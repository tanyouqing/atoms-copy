import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import { getBuildEnv } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { log } from "@/lib/log";
import type { CompactMap } from "./sourcemap";

/**
 * 构建客户端（docs/19 §3）：把源码交给构建沙箱，拿回构建产物。
 * - docker：POST 给 runner 服务，runner 为每次构建新建一个一次性容器；
 * - local：本机子进程运行同一个 sandbox/build.mjs（开发、CI、E2E 用）。
 * runner 不可用且 BUILD_FALLBACK=local 时退回本机构建，结果里 sandbox.fallback=true，界面会标出来。
 */
export interface BuildJob {
  files: Record<string, string>;
  entry: string;
  shell: string;
  jobId?: string;
}

export interface BuildError {
  file?: string;
  line?: number;
  col?: number;
  message: string;
}

export interface SandboxInfo {
  kind: "docker" | "local";
  fallback?: boolean;
  reason?: string;
  /** 沙箱故障（超时 / OOM / 没有输出）后自动重试的次数 */
  retries?: number;
  /** runner 忙（503）时排队等待的次数 */
  busyWaits?: number;
  image?: string;
  imageId?: string;
  containerId?: string;
  exitCode?: number | null;
  oomKilled?: boolean;
  timedOut?: boolean;
  ms: number;
  limits?: Record<string, string | number | boolean>;
}

export interface BuildStats {
  esbuild?: string;
  node?: string;
  files?: number;
  inputBytes?: number;
  outputBytes?: number;
  ms?: number;
}

export type RawBuildResult =
  | { ok: true; html: string; bundleLine: number; bundleLines: number; map: CompactMap; warnings?: BuildError[]; stats: BuildStats; sandbox: SandboxInfo }
  | { ok: false; errors: BuildError[]; stats?: BuildStats; sandbox: SandboxInfo; infra?: boolean };

const SCRIPT = () => path.join(process.cwd(), "sandbox", "build.mjs");

/** 本机子进程构建：与容器内运行的是同一个脚本、同一个输入输出协议。 */
export function buildLocal(job: BuildJob, timeoutMs: number, signal?: AbortSignal): Promise<RawBuildResult> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    // 输入走 stdin（本机没有单个环境变量 128KB 的顾虑，也不把源码放进进程环境）
    const child = spawn(process.execPath, [SCRIPT()], { env: { PATH: process.env.PATH ?? "", NODE_ENV: "production" }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const onAbort = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      const sandbox: SandboxInfo = { kind: "local", ms: Date.now() - t0, exitCode: code, timedOut };
      if (signal?.aborted) return reject(new AppError("ABORTED"));
      if (timedOut) return resolve({ ok: false, infra: true, errors: [{ message: `构建超过 ${Math.round(timeoutMs / 1000)} 秒未完成，已强制停止` }], sandbox });
      try {
        const r = JSON.parse(stdout.trim().split("\n").pop() ?? "") as Omit<RawBuildResult, "sandbox">;
        resolve({ ...r, sandbox } as RawBuildResult);
      } catch {
        resolve({ ok: false, infra: true, errors: [{ message: `构建器没有输出结果（退出码 ${code}）：${stderr.slice(0, 300)}` }], sandbox });
      }
    });
    child.stdin.end(JSON.stringify({ files: job.files, entry: job.entry, shell: job.shell }));
  });
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** runner 忙（503 busy）时的等待间隔：共等约 7 秒，再不行才走降级。 */
export const BUSY_BACKOFF_MS = [1000, 2000, 4000];

async function buildDocker(job: BuildJob, url: string, timeoutMs: number, token: string | undefined, signal?: AbortSignal): Promise<RawBuildResult> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${url.replace(/\/$/, "")}/build`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { "x-runner-token": token } : {}) },
      body: JSON.stringify(job),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 503 && attempt < BUSY_BACKOFF_MS.length) {
      await res.body?.cancel();
      log.info("build.runner_busy", { attempt: attempt + 1 });
      await sleep(BUSY_BACKOFF_MS[attempt] ?? 1000, signal);
      if (signal?.aborted) throw new AppError("ABORTED");
      continue;
    }
    if (!res.ok) throw Object.assign(new Error(`runner 返回 ${res.status}`), { status: res.status });
    const r = (await res.json()) as RawBuildResult;
    return attempt ? { ...r, sandbox: { ...r.sandbox, busyWaits: attempt } } : r;
  }
}

async function runOnce(job: BuildJob, signal?: AbortSignal): Promise<RawBuildResult> {
  const env = getBuildEnv();
  if (env.BUILD_MODE === "local") return buildLocal(job, env.BUILD_TIMEOUT_MS, signal);
  try {
    return await buildDocker(job, env.BUILD_RUNNER_URL, env.BUILD_TIMEOUT_MS + 10_000, env.RUNNER_TOKEN, signal);
  } catch (e) {
    if (signal?.aborted || (e instanceof AppError && e.code === "ABORTED")) throw new AppError("ABORTED");
    const reason = String((e as Error).message ?? e).slice(0, 200);
    log.warn("build.runner_unavailable", { reason, fallback: env.BUILD_FALLBACK });
    if (env.BUILD_FALLBACK === "off") throw new AppError("BUILD_UNAVAILABLE");
    const r = await buildLocal(job, env.BUILD_TIMEOUT_MS, signal);
    return { ...r, sandbox: { ...r.sandbox, fallback: true, reason } };
  }
}

/**
 * 执行一次构建。只有基础设施故障才抛错；源码本身的编译错误放在返回值 errors 里。
 * 沙箱故障（容器超时、OOM、崩溃没有输出，infra: true）不是源码能修好的，先原样重试一次；
 * 仍失败则带 infra: true 返回，由流水线直接按失败处理（回退到上一个可用版本），不消耗模型修复轮数。
 */
export async function runBuild(job: BuildJob, signal?: AbortSignal): Promise<RawBuildResult> {
  const first = await runOnce(job, signal);
  if (first.ok || !first.infra) return first;
  log.warn("build.infra_retry", { reason: first.errors[0]?.message.slice(0, 120), kind: first.sandbox.kind, oom: first.sandbox.oomKilled, timedOut: first.sandbox.timedOut });
  if (signal?.aborted) throw new AppError("ABORTED");
  const second = await runOnce({ ...job, jobId: job.jobId ? `${job.jobId}r` : undefined }, signal);
  return { ...second, sandbox: { ...second.sandbox, retries: 1 } };
}

/** 健康检查用：构建模式与 runner 状态（不影响应用自身健康，runner 不通时只报告原因）。 */
export async function buildStatus(): Promise<{ mode: string; fallback: string; runner?: { ok: boolean; image?: string; dockerApi?: string; limits?: unknown; error?: string } }> {
  const env = getBuildEnv();
  if (env.BUILD_MODE === "local") return { mode: "local", fallback: env.BUILD_FALLBACK };
  try {
    const res = await fetch(`${env.BUILD_RUNNER_URL}/health`, { headers: env.RUNNER_TOKEN ? { "x-runner-token": env.RUNNER_TOKEN } : {}, signal: AbortSignal.timeout(1500) });
    const j = (await res.json()) as { ok?: boolean; image?: string; dockerApi?: string; limits?: unknown };
    return { mode: "docker", fallback: env.BUILD_FALLBACK, runner: { ok: !!j.ok && res.ok, image: j.image, dockerApi: j.dockerApi, limits: j.limits } };
  } catch (e) {
    return { mode: "docker", fallback: env.BUILD_FALLBACK, runner: { ok: false, error: String((e as Error).message ?? e).slice(0, 120) } };
  }
}
