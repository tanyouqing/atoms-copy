import { CHARTJS_CDN, PIXEL_FONT_CSS, REACT_CDN, REACT_DOM_CDN, REACT_VERSION, TAILWIND_CDN } from "@/lib/vendor";

/**
 * 构建产物的页面外壳（docs/17 §2.2）。构建容器把打包后的 JS 放进 BUNDLE_PLACEHOLDER 所在行，
 * 并返回打包代码的起始行号，用于把预览里的报错行号映射回源码。
 * 外壳里的脚本都在 vendor 白名单内；React 以 UMD 形式加载，构建时 react / react-dom 映射到 window.React / window.ReactDOM。
 */
export const BUNDLE_PLACEHOLDER = "/*__ATOMS_BUNDLE__*/";

export const TEMPLATE_BODY_CLASS = "min-h-screen bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100";
export const FREE_BODY_CLASS = "min-h-screen bg-slate-50 text-slate-900 antialiased";

export interface ShellInput {
  lang: "zh-CN" | "en";
  title: string;
  /** Tailwind 源样式（放进 <style type="text/tailwindcss">），可为空 */
  css?: string;
  /** 一行主题样式（模板应用的 buildThemeHead 结果） */
  themeHead?: string;
  usesChart?: boolean;
  /** 自由生成的像素风应用需要引入像素字体样式表（模板应用的 themeHead 自带） */
  pixelFont?: boolean;
  bodyClass?: string;
  /** 模板配置，放进 <script id="app-config" type="application/json"> */
  config?: unknown;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** JSON 放进 <script type="application/json">：转义 `<` 防止提前闭合，转义 U+2028/2029。 */
export function serializeJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export function buildShell(o: ShellInput): string {
  const lines = [
    "<!DOCTYPE html>",
    `<html lang="${o.lang}">`,
    "<head>",
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta name="generator" content="Atoms Demo · React ${REACT_VERSION} · esbuild 沙箱构建">`,
    `<title>${escapeHtml(o.title)}</title>`,
    `<script src="${TAILWIND_CDN}"></script>`,
    `<script src="${REACT_CDN}"></script>`,
    `<script src="${REACT_DOM_CDN}"></script>`,
  ];
  if (o.usesChart) lines.push(`<script src="${CHARTJS_CDN}"></script>`);
  if (o.pixelFont) lines.push(`<link rel="stylesheet" href="${PIXEL_FONT_CSS}">`);
  if (o.css && o.css.trim()) lines.push('<style type="text/tailwindcss">', o.css.trimEnd(), "</style>");
  if (o.themeHead) lines.push(o.themeHead.replace(/\n/g, " "));
  lines.push("</head>", `<body class="${o.bodyClass ?? FREE_BODY_CLASS}">`, '<div id="root"></div>');
  if (o.config !== undefined) lines.push(`<script id="app-config" type="application/json">${serializeJson(o.config)}</script>`);
  lines.push("<script>", BUNDLE_PLACEHOLDER, "</script>", "</body>", "</html>", "");
  return lines.join("\n");
}
