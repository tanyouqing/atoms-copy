import "server-only";
import { createVersion, projectSummary, recentChat, toVersionFull, updateProject, type ProjectRow, type VersionRow } from "@/lib/db/queries";
import { AppError, isAppError } from "@/lib/errors";
import { toAppError } from "@/lib/http";
import { callJson } from "@/lib/llm/call";
import { clip, log } from "@/lib/log";
import type { Emit } from "@/lib/sse";
import { isTemplateId, type TemplateId } from "@/lib/templates/registry";
import type { QaMeta, VersionSource } from "@/types/api";
import type { RuntimeError } from "@/types/runtime";
import type { ThemeStyle } from "@/lib/templates/themes";
import { buildApp, summarizeBuild, type AppSource, type BuildMeta } from "@/lib/build";
import { mapRuntimeErrors } from "@/lib/build/sourcemap";
import { APP_FILE } from "@/lib/templates/render";
import { TIMEOUTS, configSource, fixOnce, generateConfig, generateFreeApp, patchWithRetry, restyle, type StepEnv } from "./engineer";
import { normalizeIntent, templateRejection } from "./intent";
import { FIX_BUDGET } from "@/lib/qa-limits";
import { fmtK, type Messenger } from "./messages";
import { buildPmSystem, buildPmUser } from "./prompts/pm";
import { applyQaResult } from "./qa-result";
import { PmOutputSchema, type PmOutput } from "./schemas";
import { decideStyle, sameStyle, styleName, styleOfVersion, type StylePick } from "./style";

/** 服务端 turn 编排（docs/07 §10）。所有步骤写 messages 表并发 SSE，刷新后 UI 可原样恢复。 */

export { FIX_BUDGET };

export interface TurnResult {
  versionId: string | null;
  fixRoundsUsed: number;
}

function parseJson<T>(s: string | null): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

function checkAborted(signal: AbortSignal) {
  if (signal.aborted) throw new AppError("ABORTED");
}

/** code_delta 节流（100ms 合并一次）+ 每秒刷新一次工程师消息的进度文案（只发 SSE）。 */
function deltaEmitter(emit: Emit, msg: Messenger, msgId: string, label: string) {
  let pending = "";
  let total = 0;
  let lastFlush = 0;
  let lastProgress = 0;
  const flush = () => {
    if (pending) emit({ type: "code_delta", text: pending });
    pending = "";
  };
  const onDelta = (t: string) => {
    pending += t;
    total += t.length;
    const now = Date.now();
    if (now - lastFlush >= 100) {
      flush();
      lastFlush = now;
    }
    if (now - lastProgress >= 1000) {
      msg.progress(msgId, `${label} 已写 ${fmtK(total)} 字符`);
      lastProgress = now;
    }
  };
  return { onDelta, flush };
}

interface DeliverInput {
  projectId: string;
  turnId: string;
  source: AppSource;
  /** 构建产物；构建失败时为 null */
  built: { html: string; build: BuildMeta } | null;
  versionSource: VersionSource;
  templateId: string | null;
  config: unknown | null;
  plan: PmOutput | null;
  label: string;
  parentVersionId: string | null;
  errors: RuntimeError[];
  fixRoundsUsed: number;
  /** 构建沙箱故障（超时 / OOM / 崩溃，已重试仍失败）：界面上说明原因 */
  infra?: boolean;
}

/** 构建失败的版本没有可运行的页面，存一个说明页（版本状态为 error，界面会回退到上一个可用版本）。 */
function buildFailedPage(errors: RuntimeError[]): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const items = errors.map((e) => `<li>${esc(e.message)}${e.line ? `（${esc(e.file ?? APP_FILE)} 第 ${e.line} 行）` : ""}</li>`).join("");
  return `<!DOCTYPE html>\n<html lang="zh-CN">\n<head><meta charset="UTF-8"><title>构建失败</title></head>\n<body style="font:14px system-ui;padding:24px;color:#334155"><h1 style="font-size:18px">构建失败</h1><ul>${items}</ul></body>\n</html>\n`;
}

/**
 * 入库并通知：版本 + 版本卡片 + 测试员"正在检查运行情况"消息。
 * 构建仍失败（预算用尽）时版本直接记为 error，并按 give_up 逻辑回退；此时返回 versionId=null，
 * 客户端重新拉取项目详情以同步当前版本。
 */
export function deliverVersion(d: DeliverInput, emit: Emit, msg: Messenger): TurnResult {
  const failed = !d.built || d.errors.length > 0;
  const version = createVersion({
    projectId: d.projectId,
    turnId: d.turnId,
    label: d.label,
    source: d.versionSource,
    templateId: d.templateId,
    config: d.config,
    html: d.built ? d.built.html : buildFailedPage(d.errors),
    files: d.source,
    build: d.built?.build ?? null,
    plan: d.plan,
    status: failed ? "error" : "pending",
    errors: failed ? d.errors : null,
    parentVersionId: d.parentVersionId,
  });
  const vmsg = msg.add("system", "version", version.label, { meta: { seq: version.seq, source: version.source }, versionId: version.id });
  emit({ type: "version", version: toVersionFull(version), message: vmsg });
  const meta: QaMeta = { phase: failed ? "static" : "runtime", errors: d.errors, round: d.fixRoundsUsed, outcome: "fixing" };
  const qa = msg.start("qa", "qa_report", failed ? `发现 ${d.errors.length} 个问题` : "正在检查运行情况…", { meta, versionId: version.id });
  if (!failed) return { versionId: version.id, fixRoundsUsed: d.fixRoundsUsed };

  const r = applyQaResult({ version, status: "error", errors: d.errors, qa: { outcome: "give_up", round: d.fixRoundsUsed, phase: "static", note: d.infra ? "构建沙箱异常（已自动重试一次）" : undefined } });
  if (r.message) emit({ type: "message_update", id: qa.id, patch: { status: r.message.status, content: r.message.content, meta: r.message.meta, finishedAt: r.message.finishedAt } });
  return { versionId: null, fixRoundsUsed: d.fixRoundsUsed };
}

const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);

/** 构建卡片的一行说明，例如"已在 Docker 沙箱中构建（0.8s，46.2k 字节）"。 */
function buildLine(meta: { sandbox: BuildMeta["sandbox"] | null; stats: BuildMeta["stats"] | null }): string {
  const sb = meta.sandbox;
  const where = !sb ? "构建" : sb.kind === "docker" ? "已在 Docker 隔离容器中构建" : sb.fallback ? "沙箱不可用，已在本机进程中构建" : "已在独立构建进程中构建";
  const parts = [sb ? fmtMs(sb.ms) : null, meta.stats?.outputBytes ? `${fmtK(meta.stats.outputBytes)} 字节` : null].filter(Boolean);
  return parts.length ? `${where}（${parts.join("，")}）` : where;
}

/** 一次构建（engineer_build 卡片）：源码静态检查 + 沙箱打包。 */
async function buildStep(env: StepEnv, source: AppSource, msg: Messenger) {
  const m = msg.start("engineer", "engineer_build", "正在沙箱中构建…");
  const r = await buildApp(source, env.signal);
  if (r.ok) msg.update(m.id, { status: "done", content: buildLine(r.meta), meta: summarizeBuild(r.meta) });
  else if (r.infra) msg.update(m.id, { status: "error", content: `构建沙箱异常：${r.errors[0]?.message.replace(/^构建失败：/, "") ?? "未知错误"}（已重试一次）`, meta: { sandbox: r.sandbox, stats: r.stats, errors: r.errors, infra: true } });
  else msg.update(m.id, { status: "error", content: `构建发现 ${r.errors.length} 个问题`, meta: { sandbox: r.sandbox, stats: r.stats, errors: r.errors } });
  return r;
}

/** 构建 + 服务端修复（共享 FIX_BUDGET 轮预算）：构建失败时把报错交给工程师打补丁，再重新构建。 */
async function buildQa(env: StepEnv, source: AppSource, rounds: number, msg: Messenger, emit: Emit) {
  let r = await buildStep(env, source, msg);
  let fixed = false;
  // 沙箱故障不是源码问题，交给模型修没有意义：直接按失败交付（回退到上一个可用版本）
  while (!r.ok && !r.infra && rounds < FIX_BUDGET) {
    const errors = r.errors;
    rounds++;
    const qa = msg.start("qa", "qa_report", `发现 ${errors.length} 个问题，正在修复（第 ${rounds}/${FIX_BUDGET} 轮）`, { meta: { phase: "static", errors, round: rounds, outcome: "fixing" } satisfies QaMeta });
    const eng = msg.start("engineer", "engineer_patch", "正在修复问题…");
    const d = deltaEmitter(emit, msg, eng.id, "正在修复问题…");
    try {
      const f = await fixOnce({ ...env, onDelta: d.onDelta }, { source, errors });
      d.flush();
      source = f.source;
      fixed = true;
      msg.update(eng.id, { status: "done", content: `修改了 ${f.patches.length} 处`, meta: { patches: f.patches } });
      msg.update(qa.id, { status: "done" });
    } catch (e) {
      if (!isAppError(e) || e.code !== "PATCH_FAILED") throw e;
      msg.update(eng.id, { status: "error", content: "修复未能应用" });
      msg.update(qa.id, { status: "done" });
      break;
    }
    checkAborted(env.signal);
    r = await buildStep(env, source, msg);
  }
  return { source, rounds, fixed, built: r.ok ? { html: r.html, build: r.meta } : null, errors: r.ok ? [] : r.errors, infra: !r.ok && !!r.infra };
}

export interface TurnInput {
  project: ProjectRow;
  current: VersionRow | null;
  prompt: string;
  turnId: string;
  signal: AbortSignal;
  isFirstTurn: boolean;
  /** 用户在风格卡片上选的风格 */
  style?: ThemeStyle | null;
  /** 工作台的风格切换按钮：只换风格，模板应用不调用模型 */
  styleOnly?: boolean;
}

const styleLabel = (p: StylePick) => (p.custom ? `custom：${p.custom.name}` : `${p.style}（${styleName(p)}）`);

/** 版本里存的 React 源码；旧版本（单文件 HTML，没有 files_json）返回 null。 */
function sourceOf(v: VersionRow | null): AppSource | null {
  const src = parseJson<AppSource>(v?.filesJson ?? null);
  return src && src.files && typeof src.files[APP_FILE] === "string" ? src : null;
}

/** 只换风格：不调用模型，换掉外壳里的主题后重新构建（模板应用与自由生成的 React 应用都适用）。 */
async function restyleDeliver(a: { input: TurnInput; current: VersionRow; source: AppSource; config: unknown | null; plan: PmOutput; style: StylePick }, emit: Emit, msg: Messenger): Promise<TurnResult> {
  const { current, input } = a;
  const tid = current.templateId && isTemplateId(current.templateId) ? current.templateId : null;
  const r = restyle({ source: a.source, config: a.config, templateId: tid, style: a.style });
  msg.add("engineer", "engineer_config", `已切换为「${styleName(a.style)}」`, { meta: { templateId: current.templateId, ...(r.config !== null ? { config: r.config } : {}) } });
  log.info("turn.restyle", { projectId: input.project.id, style: a.style.style, custom: !!a.style.custom });
  const qa = await buildQa({ signal: input.signal, ctx: { projectId: input.project.id, turnId: input.turnId } }, r.source, 0, msg, emit);
  return deliverVersion(
    { projectId: input.project.id, turnId: input.turnId, source: qa.source, built: qa.built, versionSource: "config_edit", templateId: current.templateId, config: r.config, plan: a.plan, label: a.plan.versionLabel, parentVersionId: current.id, errors: qa.errors, fixRoundsUsed: qa.rounds, infra: qa.infra },
    emit,
    msg,
  );
}

/** 风格切换按钮：模板应用与 React 应用瞬间切换，不经过模型。 */
function restylePlan(project: ProjectRow, current: VersionRow, currentPlan: PmOutput | null, pick: StylePick): PmOutput {
  const name = styleName(pick);
  return {
    ...(currentPlan ?? { intent: "config_edit", templateId: current.templateId, appName: project.title.slice(0, 20), features: ["换风格"], unsupported: [], language: "zh-CN", themeColor: "indigo" }),
    intent: "config_edit",
    versionLabel: `换成${name}`.slice(0, 16),
    reply: `好的，换成「${name}」，内容和数据都不变。`,
    changes: [`风格换成${name}`],
    style: pick.custom ? "custom" : pick.style,
    customTheme: pick.custom,
    styleOnly: true,
  };
}

export async function runTurn(input: TurnInput, emit: Emit, msg: Messenger): Promise<TurnResult> {
  const { project, current, prompt, turnId, signal } = input;
  const env: StepEnv = { signal, ctx: { projectId: project.id, turnId } };

  const currentPlan = parseJson<PmOutput>(current?.planJson ?? null);
  const currentConfig = parseJson<unknown>(current?.configJson ?? null);
  const currentSource = sourceOf(current);
  const currentStyle = current ? styleOfVersion(currentConfig ?? currentSource?.shell.config ?? null, currentPlan) : null;
  // React 版本（模板或自由生成）换风格只换外壳主题；旧版单文件 HTML 的模板应用也可以按配置重新生成
  const canRestyle = !!current && (!!currentSource || (!!current.templateId && isTemplateId(current.templateId) && currentConfig !== null));

  // 0. 风格切换按钮：瞬间切换，不经过模型
  if (input.styleOnly && input.style && current && canRestyle) {
    const pick: StylePick = { style: input.style };
    const plan = restylePlan(project, current, currentPlan, pick);
    msg.add("pm", "pm_plan", plan.reply, { meta: plan });
    return restyleDeliver({ input, current, source: currentSource ?? configSource(current.templateId as TemplateId, currentConfig).source, config: currentSource && !current.configJson ? null : currentConfig, plan, style: pick }, emit, msg);
  }

  // 1. 产品经理
  const pmMsg = msg.start("pm", "pm_plan", "正在分析需求…");
  const pm = await callJson({
    step: "pm",
    schema: PmOutputSchema,
    system: buildPmSystem(),
    prompt: buildPmUser({
      currentApp: current ? { title: project.title, templateId: current.configJson ? current.templateId : null, features: currentPlan?.features ?? [], config: currentConfig, style: currentStyle ? styleLabel(currentStyle) : null } : null,
      recent: recentChat(project.id).slice(0, -1),
      prompt,
      pickedStyle: !current && input.style ? styleLabel({ style: input.style }) : input.styleOnly && input.style ? styleLabel({ style: input.style }) : null,
    }),
    temperature: 0.2,
    maxOutputTokens: 800,
    timeoutMs: TIMEOUTS.pm,
    signal,
    ctx: env.ctx,
    mock: { kind: "pm", prompt, hasCurrent: !!current, currentTemplateId: current?.templateId ?? null, currentTheme: currentPlan?.themeColor ?? null, pickedStyle: input.style ?? null },
  });
  const intent = normalizeIntent(pm, current);
  const isNew = intent === "new_app" || intent === "regenerate";
  // 工作台按钮换风格（走到这里说明不能直接换主题）时，以按钮为准
  const style = input.styleOnly && input.style ? { style: input.style } : decideStyle({ pm, picked: input.style ?? null, current: currentStyle, isNew });
  const styleChanged = !isNew && !sameStyle(currentStyle, style);
  // 修改类意图保持当前模板；新建类以 PM 选择为准
  let templateIdPick = intent === "config_edit" ? (current?.templateId ?? null) : pm.templateId;
  // 新建类：模板做不出用户点名的东西（如 2048 以外的游戏被套成贪吃蛇）时改走自由生成
  if (isNew && templateIdPick && isTemplateId(templateIdPick)) {
    const reason = templateRejection(templateIdPick, prompt, pm.unsupported);
    if (reason) {
      log.info("pm.template_rejected", { projectId: project.id, templateId: templateIdPick, reason, unsupported: pm.unsupported });
      templateIdPick = null;
    }
  }
  const plan: PmOutput = { ...pm, intent, templateId: templateIdPick, style: style.custom ? "custom" : style.style, customTheme: style.custom };
  msg.update(pmMsg.id, { status: "done", content: pm.reply, meta: plan });
  log.info("pm.done", { projectId: project.id, intent, modelIntent: pm.intent, templateId: plan.templateId, prompt: clip(prompt) });
  if (input.isFirstTurn && !project.titleLocked) {
    const p = updateProject(project.id, { title: pm.appName });
    if (p) emit({ type: "project", project: projectSummary(p) });
  }
  checkAborted(signal);

  // PM 判断这次只换风格：不再调用模型，直接换主题
  if ((pm.styleOnly || input.styleOnly) && !isNew && canRestyle && current && styleChanged && intent !== "code_patch") {
    return restyleDeliver({ input, current, source: currentSource ?? configSource(current.templateId as TemplateId, currentConfig).source, config: currentSource && !current.configJson ? null : currentConfig, plan, style }, emit, msg);
  }

  // 2. 工程师：得到 React 源码
  let source: AppSource;
  let versionSource: VersionSource;
  let templateId: TemplateId | null = null;
  let config: unknown | null = null;

  const templateNew = isNew && plan.templateId && isTemplateId(plan.templateId);
  const configEdit = intent === "config_edit" && current?.templateId && isTemplateId(current.templateId) && currentConfig !== null;

  const runFree = async (currentCode?: string, legacy?: boolean) => {
    const m = msg.start("engineer", "engineer_code", "正在编写代码…");
    const d = deltaEmitter(emit, msg, m.id, "正在编写代码…");
    const out = await generateFreeApp({ ...env, onDelta: d.onDelta }, { pm: plan, prompt, style, currentCode, legacy });
    d.flush();
    const chars = out.files[APP_FILE]?.length ?? 0;
    msg.update(m.id, { status: "done", content: `已完成代码编写（App.jsx，${fmtK(chars)} 字符）`, meta: { chars, files: [APP_FILE] } });
    return out;
  };

  if (templateNew || configEdit) {
    const tid = (configEdit ? current?.templateId : plan.templateId) as TemplateId;
    const m = msg.start("engineer", "engineer_config", "正在填写应用配置…");
    try {
      // 修改配置时沿用当前 App.jsx（之前的代码修改不会丢）
      const r = await generateConfig(env, { templateId: tid, pm: plan, prompt, currentConfig: configEdit ? currentConfig : null, style, currentSource: configEdit ? currentSource : null });
      source = r.source;
      config = r.config;
      templateId = tid;
      versionSource = configEdit ? "config_edit" : "template";
      msg.update(m.id, { status: "done", content: "已生成应用配置", meta: { templateId: tid, config } });
    } catch (e) {
      // 新建时配置两次都不合法：降级为自由生成，保证主流程有结果（README 设计说明）
      if (!isAppError(e) || e.code !== "LLM_BAD_OUTPUT" || configEdit) throw e;
      msg.update(m.id, { status: "error", content: "模板配置未通过校验，改为自由编写代码" });
      source = await runFree();
      versionSource = "free";
    }
  } else if (intent === "code_patch" && current && currentSource) {
    const m = msg.start("engineer", "engineer_patch", "正在修改代码…");
    const d = deltaEmitter(emit, msg, m.id, "正在修改代码…");
    const r = await patchWithRetry({ ...env, onDelta: d.onDelta }, { source: currentSource, pm: plan, prompt, style });
    d.flush();
    // 模板应用改了代码后仍保留模板与配置：之后改配置会沿用改过的 App.jsx
    templateId = current.templateId && isTemplateId(current.templateId) && currentConfig !== null ? current.templateId : null;
    config = templateId ? currentConfig : null;
    source = r.source;
    // 修改里带了换风格：顺便换外壳主题
    if (styleChanged) ({ source, config } = restyle({ source, config, templateId, style }));
    versionSource = r.rewritten ? "free" : "patch";
    const chars = source.files[APP_FILE]?.length ?? 0;
    msg.update(m.id, {
      status: "done",
      content: r.rewritten ? `已完成代码编写（App.jsx，${fmtK(chars)} 字符）（局部修改未成功，已整体重写）` : `修改了 ${r.patches.length} 处`,
      meta: r.rewritten ? { patches: [], fallback: "rewrite" } : { patches: r.patches },
    });
  } else if (intent === "code_patch" && current) {
    // 旧版单文件 HTML 应用：在原有功能基础上改写为 React
    log.info("turn.legacy_rewrite", { projectId: project.id, versionId: current.id });
    source = await runFree(current.html, true);
    versionSource = "free";
  } else {
    source = await runFree();
    versionSource = "free";
  }
  checkAborted(signal);

  // 3. 构建（沙箱）+ 测试员：构建失败时服务端修复
  const qa = await buildQa(env, source, 0, msg, emit);
  checkAborted(signal);

  // 4. 入库
  return deliverVersion(
    {
      projectId: project.id,
      turnId,
      source: qa.source,
      built: qa.built,
      versionSource,
      templateId,
      config,
      plan,
      label: plan.versionLabel,
      parentVersionId: current?.id ?? null,
      errors: qa.errors,
      fixRoundsUsed: qa.rounds,
      infra: qa.infra,
    },
    emit,
    msg,
  );
}

export interface FixInput {
  project: ProjectRow;
  version: VersionRow;
  turnId: string;
  errors: RuntimeError[];
  round: number;
  signal: AbortSignal;
  manual: boolean;
}

/**
 * 运行时报错的修复（docs/06 POST /api/fix）：报错位置经 source map 映射回 App.jsx，
 * 打补丁后重新构建。补丁或构建失败抛 PATCH_FAILED，由客户端按预算决定下一步。
 */
export async function runFix(input: FixInput, emit: Emit, msg: Messenger, qaMsgId: string | null): Promise<TurnResult> {
  const { project, version, round, signal } = input;
  const env: StepEnv = { signal, ctx: { projectId: project.id, turnId: input.turnId } };
  const source = sourceOf(version);
  const build = parseJson<BuildMeta>(version.buildJson);
  const errors = build ? mapRuntimeErrors(input.errors, build) : input.errors;
  const meta: QaMeta = { phase: "runtime", errors, round, outcome: "fixing" };
  const content = `发现 ${errors.length} 个问题，正在修复（第 ${round}/${FIX_BUDGET} 轮）`;
  if (qaMsgId) msg.update(qaMsgId, { status: "done", content, meta });
  else msg.add("qa", "qa_report", content, { meta, versionId: version.id });
  if (!source) throw new AppError("PATCH_FAILED", undefined, "旧版本（单文件 HTML）不支持自动修复，请描述需求重新生成");

  const eng = msg.start("engineer", "engineer_patch", "正在修复问题…");
  const d = deltaEmitter(emit, msg, eng.id, "正在修复问题…");
  const r = await fixOnce({ ...env, onDelta: d.onDelta }, { source, errors });
  d.flush();
  msg.update(eng.id, { status: "done", content: `修改了 ${r.patches.length} 处`, meta: { patches: r.patches } });
  checkAborted(signal);
  const b = await buildStep(env, r.source, msg);
  if (!b.ok) throw new AppError("PATCH_FAILED", undefined, "修复后的代码没有通过构建");
  checkAborted(signal);

  const plan = parseJson<PmOutput>(version.planJson);
  return deliverVersion(
    {
      projectId: project.id,
      turnId: input.turnId,
      source: r.source,
      built: { html: b.html, build: b.meta },
      versionSource: "fix",
      templateId: version.templateId,
      config: parseJson<unknown>(version.configJson),
      plan,
      label: `修复：${version.label}`.slice(0, 16),
      parentVersionId: version.id,
      errors: [],
      fixRoundsUsed: round,
    },
    emit,
    msg,
  );
}

/**
 * 统一收尾：成功发 done；用户停止 → 消息置 stopped + "已停止"；
 * 其他错误 → running 消息置 error、插入系统错误消息（可关闭）、发 error 事件。
 */
export async function guardTurn(opts: { turnId: string; signal: AbortSignal; emit: Emit; msg: Messenger; systemErrorMessage: boolean; logCtx: Record<string, unknown> }, fn: () => Promise<TurnResult>) {
  const { emit, msg, turnId } = opts;
  const t0 = Date.now();
  try {
    const r = await fn();
    emit({ type: "done", turnId, versionId: r.versionId, fixRoundsUsed: r.fixRoundsUsed });
    log.info("turn.done", { ...opts.logCtx, turnId, versionId: r.versionId, fixRoundsUsed: r.fixRoundsUsed, ms: Date.now() - t0 });
  } catch (e) {
    const aborted = opts.signal.aborted || (isAppError(e) && e.code === "ABORTED");
    if (aborted) {
      msg.finishAll("stopped");
      msg.add("system", "notice", "已停止");
      emit({ type: "done", turnId, versionId: null, fixRoundsUsed: 0 });
      log.info("turn.stopped", { ...opts.logCtx, turnId, ms: Date.now() - t0 });
      return;
    }
    const err = toAppError(e);
    if (err.code === "INTERNAL") log.error("turn.error", { ...opts.logCtx, turnId, err: String(e instanceof Error ? e.stack : e).slice(0, 1000) });
    else log.warn("turn.failed", { ...opts.logCtx, turnId, code: err.code, ms: Date.now() - t0 });
    msg.finishAll("error", err.message);
    if (opts.systemErrorMessage) msg.add("system", "error", err.message, { status: "error", meta: { code: err.code, retryable: err.retryable } });
    emit({ type: "error", code: err.code, message: err.message, retryable: err.retryable });
  }
}

