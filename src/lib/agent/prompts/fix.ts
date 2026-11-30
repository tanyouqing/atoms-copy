import type { RuntimeError } from "@/types/runtime";
import { PATCH_RULES } from "./patch";

/** 修复提示词（docs/07 §8，React 版）。改动需同步更新 docs/07。 */
export function buildFixSystem(): string {
  return `你是 Leo，AI 应用开发团队里的前端工程师。测试员 Iris 在构建或运行 React 应用时发现了问题，你需要用最小的修改修复它们。不要重写整个文件，而是输出若干个 SEARCH/REPLACE 修改块。修复时不要删除功能，不要改变界面设计。

${PATCH_RULES()}`;
}

const MAIN_FILE = "App.jsx";

/** React 生产包里的压缩报错（Minified React error #N）换成可读的说明，方便模型定位。 */
const REACT_ERRORS: Record<string, string> = {
  "31": "对象不能直接作为 React 子元素渲染（在 JSX 里渲染了一个对象或 Date，应该渲染其中的字段或转成字符串）",
  "130": "元素类型无效：渲染了 undefined 的组件（多半是 import 的名字写错，或 kit.jsx 里没有这个导出）",
  "152": "组件没有返回内容（render 返回了 undefined，应返回 JSX 或 null）",
  "185": "更新次数过多：在 useEffect / 渲染里无条件地 setState 造成了死循环",
  "300": "渲染时调用的 Hook 数量与上一次不同（Hook 放在了条件或循环里）",
  "301": "重新渲染次数过多：在渲染过程中直接调用了 setState",
  "310": "渲染时调用的 Hook 数量比上一次多（Hook 放在了条件或提前 return 之后）",
  "321": "Hook 只能在函数组件顶层调用",
};

export function explainReactError(message: string): string {
  const m = /Minified React error #(\d+)/.exec(message);
  if (!m) return message;
  const hint = REACT_ERRORS[m[1]!];
  return hint ? `React 错误 #${m[1]}：${hint}` : message.replace(/;?\s*visit https?:\/\/\S+.*$/, "");
}

/** 去重（按 message），最多 5 条。 */
export function dedupeErrors(errors: RuntimeError[]): RuntimeError[] {
  const seen = new Set<string>();
  return errors.filter((e) => (seen.has(e.message) ? false : (seen.add(e.message), true))).slice(0, 5);
}

export function formatErrors(errors: RuntimeError[]): string {
  return dedupeErrors(errors)
    .map((e) => {
      const file = e.file ?? MAIN_FILE;
      const pos = e.line ? `（${file} 第 ${e.line} 行${e.col ? `，第 ${e.col} 列` : ""}）` : "";
      const ro = e.line && e.file && e.file !== MAIN_FILE ? "。出错位置在只读文件里，请检查 App.jsx 中调用它的方式" : "";
      return `- [${e.type}] ${explainReactError(e.message)}${pos}${ro}`;
    })
    .join("\n");
}

/** 报错行 ±8 行的带行号片段（只取 App.jsx 里的位置），重叠区间合并。 */
export function buildExcerpts(code: string, errors: RuntimeError[]): string {
  const lines = code.split("\n");
  const ranges = dedupeErrors(errors)
    .filter((e) => e.line && e.line > 0 && (!e.file || e.file === MAIN_FILE))
    .map((e) => [Math.max(1, (e.line as number) - 8), Math.min(lines.length, (e.line as number) + 8)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  if (!ranges.length) return "（无行号信息）";
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  const width = String(lines.length).length;
  return merged
    .map(([a, b]) =>
      lines
        .slice(a - 1, b)
        .map((l, i) => `  ${String(a + i).padStart(width)} | ${l}`)
        .join("\n"),
    )
    .join("\n  ...\n");
}

export function buildFixUser(v: { currentCode: string; errors: RuntimeError[] }): string {
  return `## 当前代码（App.jsx）
${v.currentCode}

## 测试员发现的问题
${formatErrors(v.errors)}

## 报错位置附近的代码（带行号，仅供定位，SEARCH 中不要包含行号）
${buildExcerpts(v.currentCode, v.errors)}

请输出 SEARCH/REPLACE 修改块来修复以上问题。`;
}
