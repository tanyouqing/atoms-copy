import "server-only";
import { nanoid } from "nanoid";
import type { RuntimeError } from "@/types/runtime";
import { runBuild, type BuildError, type BuildStats, type SandboxInfo } from "./client";
import { buildShell, type ShellInput } from "./shell";
import type { CompactMap } from "./sourcemap";
import { checkSource } from "./source-check";

/**
 * React 应用的构建入口（docs/19）：源码静态检查 → 构建沙箱（esbuild，一次性容器）→ 页面。
 * 版本里存三样东西：源码与外壳参数（files_json）、构建产物 HTML（html）、构建元数据（build_json，含沙箱信息与 source map）。
 */
export const ENTRY = "App.jsx";

export interface AppSource {
  files: Record<string, string>;
  /** 页面外壳参数（标题、主题、配置等）。修改 / 修复时沿用，换风格时只改这里 */
  shell: ShellInput;
  /** 模型可以修改的文件（模板应用的 kit.jsx 只读） */
  editable?: string[];
}

/** 存进 versions.build_json 的构建元数据。 */
export interface BuildMeta {
  bundleLine: number;
  bundleLines: number;
  map: CompactMap;
  sandbox: SandboxInfo;
  stats: BuildStats;
}

/** 发给前端的构建摘要（不含外壳与 source map）。 */
export interface BuildSummary {
  sandbox: SandboxInfo;
  stats: BuildStats;
}

export type BuildOutcome =
  | { ok: true; html: string; meta: BuildMeta }
  /** infra：沙箱故障（超时 / OOM / 崩溃），已自动重试过一次，不是源码问题 */
  | { ok: false; errors: RuntimeError[]; sandbox: SandboxInfo | null; stats: BuildStats | null; infra?: boolean };

const toRuntimeError = (e: BuildError): RuntimeError => ({ type: "static", message: `构建失败：${e.message}`, ...(e.file ? { file: e.file } : {}), ...(e.line ? { line: e.line } : {}), ...(e.col ? { col: e.col } : {}) });

export const editableFiles = (src: AppSource): string[] => src.editable ?? Object.keys(src.files);

/** 源码里用到 Chart.js（window.Chart / new Chart）时外壳自动引入。 */
const usesChart = (files: Record<string, string>) => Object.values(files).some((s) => /\bwindow\.Chart\b|\bnew\s+Chart\s*\(/.test(s));

export async function buildApp(src: AppSource, signal?: AbortSignal): Promise<BuildOutcome> {
  const pre = checkSource(src.files, { editable: editableFiles(src) });
  if (pre.length) return { ok: false, errors: pre, sandbox: null, stats: null };
  const shell = buildShell({ ...src.shell, usesChart: src.shell.usesChart || usesChart(src.files) });
  const r = await runBuild({ files: src.files, entry: ENTRY, shell, jobId: nanoid(10).replace(/[^A-Za-z0-9_-]/g, "x") }, signal);
  if (!r.ok) return { ok: false, errors: r.errors.map(toRuntimeError), sandbox: r.sandbox, stats: r.stats ?? null, ...(r.infra ? { infra: true } : {}) };
  return { ok: true, html: r.html, meta: { bundleLine: r.bundleLine, bundleLines: r.bundleLines, map: r.map, sandbox: r.sandbox, stats: r.stats } };
}

export function summarizeBuild(meta: BuildMeta | null): BuildSummary | null {
  return meta ? { sandbox: meta.sandbox, stats: meta.stats } : null;
}
