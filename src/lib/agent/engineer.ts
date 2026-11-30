import "server-only";
import { APP_FILE, freeSource, loadContract, loadExampleText, restyleSource, templateSource } from "@/lib/templates/render";
import type { AppSource } from "@/lib/build";
import { callJson, streamCode, type CallCtx } from "@/lib/llm/call";
import { AppError } from "@/lib/errors";
import { getTemplateMeta, type TemplateId } from "@/lib/templates/registry";
import { TEMPLATE_SCHEMAS } from "@/lib/templates/schemas";
import { stripSeedData } from "@/lib/templates/seeds";
import type { RuntimeError } from "@/types/runtime";
import { cleanJsx, extractJsx, joinContinuation } from "./extract";
import { applyPatches, describeFailures, parsePatches, summarizePatches, type Patch } from "./patch";
import { buildConfigSystem, buildConfigUserEdit, buildConfigUserNew } from "./prompts/config";
import { buildFixSystem, buildFixUser } from "./prompts/fix";
import { buildContinueUser, buildFreeSystem, buildFreeUserNew, buildFreeUserRewrite } from "./prompts/free";
import { buildPatchRetrySuffix, buildPatchSystem, buildPatchUser } from "./prompts/patch";
import type { PmOutput } from "./schemas";
import { applyStyle, styleName, type StylePick } from "./style";

/**
 * 工程师（Leo）的各个步骤（docs/07 §5–§8）。只负责调用模型与处理输出，得到 React 源码（AppSource）；
 * 构建（沙箱）与入库由 pipeline 负责。
 */

export const TIMEOUTS = { pm: 45_000, config: 45_000, free: 150_000, patch: 150_000, fix: 90_000 } as const;

export interface StepEnv {
  signal: AbortSignal;
  ctx: CallCtx;
  onDelta?: (t: string) => void;
}

const LANG = (l: string) => (l === "en" ? "English" : "简体中文");

// ---------- 模板配置 ----------

export async function generateConfig(env: StepEnv, a: { templateId: TemplateId; pm: PmOutput; prompt: string; currentConfig: unknown | null; style: StylePick; currentSource?: AppSource | null }): Promise<{ config: unknown; source: AppSource }> {
  const meta = getTemplateMeta(a.templateId);
  const system = buildConfigSystem({ templateName: meta.name, contract: loadContract(a.templateId), example: loadExampleText(a.templateId), language: LANG(a.pm.language), themeColor: a.pm.themeColor });
  const prompt = a.currentConfig !== null ? buildConfigUserEdit({ currentConfig: a.currentConfig, changes: a.pm.changes, prompt: a.prompt }) : buildConfigUserNew({ appName: a.pm.appName, prompt: a.prompt, features: a.pm.features });
  const raw: unknown = await callJson({
    step: "config",
    schema: TEMPLATE_SCHEMAS[a.templateId],
    system,
    prompt,
    temperature: 0.3,
    maxOutputTokens: 4000,
    timeoutMs: TIMEOUTS.config,
    signal: env.signal,
    ctx: env.ctx,
    mock: { kind: "config", templateId: a.templateId, themeColor: a.pm.themeColor, currentConfig: a.currentConfig, prompt: a.prompt },
  });
  // 新建应用不带示例数据（从空白状态开始）；修改时保留用户已有的配置
  // 风格由服务端写入，不依赖模型照抄
  return configSource(a.templateId, applyStyle(a.currentConfig === null ? stripSeedData(a.templateId, raw) : raw, a.style), a.currentSource);
}

/**
 * 模板配置 → 源码。配置里的 theme 决定外壳里的主题样式。
 * 传入当前源码时沿用它的文件（App.jsx 可能被补丁改过），只换外壳。
 */
export function configSource(templateId: TemplateId, config: unknown, current?: AppSource | null): { config: unknown; source: AppSource } {
  const { config: parsed, ...source } = templateSource(templateId, config);
  return { config: parsed, source: current ? { ...source, files: current.files } : source };
}

/** 只换风格：不调用模型，换掉外壳里的主题后重新构建（"换成像素风"瞬间生效）。模板应用同时更新配置。 */
export function restyle(a: { source: AppSource; config: unknown | null; templateId: TemplateId | null; style: StylePick }): { config: unknown | null; source: AppSource } {
  if (a.templateId && a.config !== null) return configSource(a.templateId, applyStyle(a.config, a.style), a.source);
  return { config: null, source: restyleSource(a.source, a.style) };
}

// ---------- 自由生成（含截断续写） ----------

/**
 * 生成 / 重写 App.jsx。currentCode 存在时在其基础上修改（legacy=true 表示旧版 HTML，改写为 React）。
 * 返回完整源码（外壳按当前 PM 计划与风格生成）。
 */
export async function generateFreeApp(env: StepEnv, a: { pm: PmOutput; prompt: string; style: StylePick; currentCode?: string; legacy?: boolean }): Promise<AppSource> {
  const system = buildFreeSystem();
  const prompt = a.currentCode
    ? buildFreeUserRewrite({ currentCode: a.currentCode, changes: a.pm.changes.length ? a.pm.changes : a.pm.features, prompt: a.prompt, legacy: a.legacy })
    : buildFreeUserNew({ appName: a.pm.appName, language: LANG(a.pm.language), prompt: a.prompt, features: a.pm.features, styleName: styleName(a.style) });
  const common = { step: "free" as const, system, temperature: 0.5, maxOutputTokens: 16000, timeoutMs: TIMEOUTS.free, signal: env.signal, ctx: env.ctx, mock: { kind: "free" as const, prompt: a.prompt }, onDelta: env.onDelta };
  const first = await streamCode({ ...common, prompt });
  let text = first.text;
  if (first.finishReason === "length") {
    const head = cleanJsx(text);
    const cont = await streamCode({ ...common, prompt: buildContinueUser(head.slice(-1500)), attempt: 2 });
    if (cont.finishReason === "length") throw new AppError("LLM_TRUNCATED");
    text = joinContinuation(head.trimEnd(), cont.text);
  }
  const code = extractJsx(text);
  return freeSource({ code, title: a.pm.appName, language: a.pm.language, themeColor: a.pm.themeColor, style: a.style });
}

// ---------- 补丁（修改 / 修复共用） ----------

interface PatchRun {
  step: "patch" | "fix";
  system: string;
  prompt: string;
  code: string;
  mock: Parameters<typeof streamCode>[0]["mock"];
}

/** 输出补丁 → 应用；失败时把失败原因追加到提示词重试 1 次。返回 null 表示两次都失败。 */
async function patchTwice(env: StepEnv, r: PatchRun): Promise<{ code: string; patches: Patch[] } | null> {
  let prompt = r.prompt;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const out = await streamCode({
      step: r.step,
      system: r.system,
      prompt,
      temperature: 0.1,
      maxOutputTokens: 6000,
      timeoutMs: r.step === "fix" ? TIMEOUTS.fix : TIMEOUTS.patch,
      signal: env.signal,
      ctx: env.ctx,
      mock: r.mock,
      onDelta: env.onDelta,
      attempt,
    });
    const patches = parsePatches(out.text);
    const applied = applyPatches(r.code, patches);
    if (applied.ok) return { code: applied.html, patches: summarizePatches(patches) };
    prompt = r.prompt + buildPatchRetrySuffix(describeFailures(applied.failures));
  }
  return null;
}

const withCode = (src: AppSource, code: string): AppSource => ({ ...src, files: { ...src.files, [APP_FILE]: code } });

export interface PatchOutcome {
  source: AppSource;
  patches: Patch[];
  rewritten: boolean;
}

/** code_patch：补丁失败重试 1 次，仍失败则整个 App.jsx 重写（docs/07 §7.5）。 */
export async function patchWithRetry(env: StepEnv, a: { source: AppSource; pm: PmOutput; prompt: string; style: StylePick }): Promise<PatchOutcome> {
  const code = a.source.files[APP_FILE] ?? "";
  const r = await patchTwice(env, { step: "patch", system: buildPatchSystem(), prompt: buildPatchUser({ currentCode: code, changes: a.pm.changes, prompt: a.prompt }), code, mock: { kind: "patch", prompt: a.prompt } });
  if (r) return { source: withCode(a.source, r.code), patches: r.patches, rewritten: false };
  const fresh = await generateFreeApp(env, { pm: a.pm, prompt: a.prompt, style: a.style, currentCode: code });
  // 重写只换代码，外壳（标题、主题、模板配置）沿用当前版本
  return { source: withCode(a.source, fresh.files[APP_FILE] ?? ""), patches: [], rewritten: true };
}

/** 修复一轮：补丁失败重试 1 次，仍失败抛 PATCH_FAILED（修复不走整页重写）。 */
export async function fixOnce(env: StepEnv, a: { source: AppSource; errors: RuntimeError[] }): Promise<{ source: AppSource; patches: Patch[] }> {
  const code = a.source.files[APP_FILE] ?? "";
  const r = await patchTwice(env, { step: "fix", system: buildFixSystem(), prompt: buildFixUser({ currentCode: code, errors: a.errors }), code, mock: { kind: "fix", code } });
  if (!r) throw new AppError("PATCH_FAILED");
  return { source: withCode(a.source, r.code), patches: r.patches };
}
