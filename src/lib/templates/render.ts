import "server-only";
import fs from "node:fs";
import path from "node:path";
import { buildApp, type AppSource, type BuildMeta } from "@/lib/build";
import { TEMPLATE_BODY_CLASS, type ShellInput } from "@/lib/build/shell";
import { applyStyle, type StylePick } from "@/lib/agent/style";
import { AppError } from "@/lib/errors";
import { getTemplateMeta, type TemplateId } from "./registry";
import { TEMPLATE_SCHEMAS, type LedgerConfig } from "./schemas";
import { buildThemeHead, type ThemeInput } from "./themes";

const TEMPLATES_DIR = path.join(process.cwd(), "templates");
const cache = new Map<string, string>();

function exists(rel: string): boolean {
  return fs.existsSync(path.join(TEMPLATES_DIR, rel));
}

function readCached(rel: string): string {
  let text = cache.get(rel);
  if (text === undefined) {
    text = fs.readFileSync(path.join(TEMPLATES_DIR, rel), "utf8");
    cache.set(rel, text);
  }
  return text;
}

/** 模板契约原文（§4.0 共享类型 + 该模板类型），用于配置提示词的 {{CONTRACT}}。 */
export function loadContract(id: TemplateId): string {
  return `${readCached("_shared/contract-base.ts.txt").trimEnd()}\n\n${readCached(`${id}/contract.ts.txt`).trimEnd()}\n`;
}

/** example.json 原文，用于配置提示词的 {{EXAMPLE}}、LLM_MOCK 和 dev 画廊。 */
export function loadExampleText(id: TemplateId): string {
  return readCached(`${id}/example.json`);
}

export function loadExample(id: TemplateId): unknown {
  return JSON.parse(loadExampleText(id));
}

function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/**
 * docs/08 §4.2：seedEntries 中早于 60 天前的日期平移到最近 30 天内（保持"距今天数"对 30 取模），
 * 让用户打开记账本时本月能看到数据。这是唯一允许在渲染时改写配置的逻辑。
 */
export function shiftLedgerDates(config: LedgerConfig, now: Date = new Date()): LedgerConfig {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const DAY = 86_400_000;
  return {
    ...config,
    seedEntries: config.seedEntries.map((e) => {
      const ageDays = Math.round((today.getTime() - parseYmd(e.date).getTime()) / DAY);
      if (ageDays <= 60) return e;
      return { ...e, date: ymd(new Date(today.getTime() - (ageDays % 30) * DAY)) };
    }),
  };
}

/** 校验配置（含记账本的日期平移）。不合法抛 zod 错误。 */
export function parseTemplateConfig(id: TemplateId, config: unknown, now: Date = new Date()): unknown {
  let parsed: unknown = TEMPLATE_SCHEMAS[id].parse(config);
  if (id === "ledger") parsed = shiftLedgerDates(parsed as LedgerConfig, now);
  return parsed;
}

/** 模板只读的共享组件库。 */
export const KIT_FILE = "kit.jsx";
export const APP_FILE = "App.jsx";

const sharedCss = (id?: TemplateId) => [readCached("_shared/base.css"), id && exists(`${id}/styles.css`) ? readCached(`${id}/styles.css`) : ""].filter(Boolean).join("\n");
export const kitSource = () => readCached(`_shared/${KIT_FILE}`);

/**
 * 模板应用的 React 源码（docs/17 §2.1）：App.jsx（模板页面，可被补丁修改）+ kit.jsx（共享组件库，只读），
 * 外壳里放 Tailwind 源样式、主题样式与 APP_CONFIG。
 */
export function templateSource(id: TemplateId, config: unknown, now: Date = new Date()): AppSource & { config: unknown } {
  const parsed = parseTemplateConfig(id, config, now);
  const { title, theme, locale } = parsed as { title: string; theme: ThemeInput; locale?: string };
  const shell: ShellInput = { lang: locale === "en" ? "en" : "zh-CN", title, css: sharedCss(id), themeHead: buildThemeHead(theme), usesChart: getTemplateMeta(id).usesChart, bodyClass: TEMPLATE_BODY_CLASS, config: parsed };
  return { files: { [APP_FILE]: readCached(`${id}/App.jsx`), [KIT_FILE]: kitSource() }, shell, editable: [APP_FILE], config: parsed };
}

/**
 * 自由生成的应用（docs/17 §2.3）：模型只写 App.jsx，和模板共用 kit.jsx、基础样式与主题，
 * 所以换风格只需要换外壳里的主题，不必改代码。
 */
export function freeSource(a: { code: string; title: string; language: "zh-CN" | "en"; themeColor: string; style: StylePick }): AppSource {
  const config = applyStyle({ title: a.title, emoji: "", locale: a.language, theme: { primary: a.themeColor, mode: "light" } }, a.style);
  return {
    files: { [APP_FILE]: a.code, [KIT_FILE]: kitSource() },
    shell: { lang: a.language, title: a.title, css: sharedCss(), themeHead: buildThemeHead(config.theme as ThemeInput), bodyClass: TEMPLATE_BODY_CLASS, config },
    editable: [APP_FILE],
  };
}

/** 换风格：把外壳配置里的 theme 换掉并重新生成主题样式，源码不变。 */
export function restyleSource(src: AppSource, pick: StylePick, config?: unknown): AppSource {
  const next = applyStyle(config ?? src.shell.config ?? {}, pick) as { theme?: ThemeInput };
  return { ...src, shell: { ...src.shell, config: next, themeHead: buildThemeHead(next.theme) } };
}

/** 模板 + 配置 → 构建好的页面。模板源码不该编译失败，失败即视为内部错误。 */
export async function renderTemplate(id: TemplateId, config: unknown, opts: { now?: Date; signal?: AbortSignal } = {}): Promise<{ html: string; source: AppSource; build: BuildMeta; config: unknown }> {
  const { config: parsed, ...source } = templateSource(id, config, opts.now);
  const r = await buildApp(source, opts.signal);
  if (!r.ok) throw new AppError("INTERNAL", undefined, `模板 ${id} 构建失败：${r.errors.map((e) => e.message).join("；").slice(0, 300)}`);
  return { html: r.html, source, build: r.meta, config: parsed };
}
