import { AppError } from "@/lib/errors";

/**
 * 从模型输出中提取 JSON 对象文本（docs/07 §4）：去掉 ``` 围栏，
 * 取第一个 `{` 到与之匹配的 `}`（跳过字符串中的括号）。找不到返回 null。
 */
export function extractJson(text: string): string | null {
  const s = text.replace(/```(?:json)?/gi, "");
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

export function parseJsonLoose(text: string): unknown {
  const raw = extractJson(text);
  if (raw === null) throw new SyntaxError("输出中没有 JSON 对象");
  return JSON.parse(raw) as unknown;
}

/** 去掉开头的 ```html / ``` 与结尾的 ```。 */
export function stripFences(text: string): string {
  return text.replace(/^\s*```[a-zA-Z]*\s*\n?/, "").replace(/\n?```\s*$/, "");
}

/** 续写拼接：去掉续写开头与 buffer 末尾的重叠（N 从 200 试到 10）。 */
export function joinContinuation(buffer: string, cont: string): string {
  const c = stripFences(cont);
  for (let n = Math.min(200, buffer.length, c.length); n >= 10; n--) {
    if (buffer.endsWith(c.slice(0, n))) return buffer + c.slice(n);
  }
  return buffer + c;
}

/** 去掉 ``` 围栏与代码前的说明文字：起点为第一行 import / export / const / function / let。 */
export function cleanJsx(text: string): string {
  // 有代码块时取第一个代码块的内容（没有结尾围栏说明被截断，取到末尾）
  const block = /```[a-zA-Z]*[ \t]*\n([\s\S]*?)(?:\n```|$)/.exec(text);
  let s = block ? block[1]! : text;
  const start = s.search(/^(import|export|const|function|let)\b/m);
  if (start > 0) s = s.slice(start);
  return s.trim();
}

/** 从模型输出中提取 App.jsx（docs/07 §6.3，React 版）。没有 export default 抛 LLM_BAD_OUTPUT。 */
export function extractJsx(text: string): string {
  const s = cleanJsx(text);
  if (!/\bexport\s+default\b/.test(s)) throw new AppError("LLM_BAD_OUTPUT", undefined, "模型没有输出 React 组件（缺少 export default），请重试");
  return s + "\n";
}
