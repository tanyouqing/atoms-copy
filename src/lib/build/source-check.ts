import type { RuntimeError } from "@/types/runtime";

/**
 * React 源码的静态检查（docs/17 §4），在送进构建沙箱之前做。
 * 构建器本身已经拒绝 react / react-dom 以外的导入；这里补上"生成物不得发网络请求"等规则，
 * 带文件名和行号，交给修复提示词。纯函数。
 */
export const MAX_SOURCE_LENGTH = 60_000;

const RULES: { re: RegExp; message: string }[] = [
  { re: /\bfetch\s*\(/, message: "不允许调用 fetch：生成的应用不能发网络请求，数据请用 localStorage" },
  { re: /\bXMLHttpRequest\b/, message: "不允许使用 XMLHttpRequest：生成的应用不能发网络请求" },
  { re: /\bnew\s+WebSocket\b|\bEventSource\b/, message: "不允许建立 WebSocket / EventSource 连接" },
  { re: /\bsendBeacon\s*\(/, message: "不允许调用 navigator.sendBeacon" },
  { re: /\bimport\s*\(/, message: "不允许动态 import()，请用文件顶部的静态 import" },
  { re: /\beval\s*\(|\bnew\s+Function\s*\(/, message: "不允许使用 eval / new Function" },
  { re: /\bReactDOM\.render\s*\(|\bcreateRoot\s*\(/, message: "不要自己挂载 React（ReactDOM.render / createRoot），只需 export default 根组件，构建时会自动挂载" },
];

/** 去掉注释和字符串内容（保留换行，行号不变），避免把文案里的单词当成调用。 */
function stripCommentsAndStrings(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => m.replace(/[^\n]/g, " "));
}

export function checkSource(files: Record<string, string>, opts: { editable?: string[] } = {}): RuntimeError[] {
  const errors: RuntimeError[] = [];
  const editable = opts.editable ?? Object.keys(files);
  for (const name of editable) {
    const src = files[name];
    if (src === undefined) continue;
    if (src.length > MAX_SOURCE_LENGTH) errors.push({ type: "static", file: name, message: `${name} 长度 ${src.length} 超过上限 ${MAX_SOURCE_LENGTH} 字符` });
    const lines = stripCommentsAndStrings(src).split("\n");
    for (const rule of RULES) {
      const i = lines.findIndex((l) => rule.re.test(l));
      if (i >= 0) errors.push({ type: "static", file: name, line: i + 1, message: rule.message });
    }
  }
  return errors;
}
