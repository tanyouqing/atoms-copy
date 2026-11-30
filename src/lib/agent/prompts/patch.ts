import { bullets } from "./config";
import { KIT_API } from "./free";

/** 补丁提示词（docs/07 §7.2、§7.3、§7.5，React 版）。改动需同步更新 docs/07。 */
export const PATCH_RULES = () => `## 修改块格式
<<<<<<< SEARCH
要被替换的原代码
=======
替换后的新代码
>>>>>>> REPLACE

## 规则
1. SEARCH 部分必须从当前 App.jsx 中逐字复制，包括缩进和空格，必须是连续的完整行。
2. SEARCH 部分要足够短但在整个文件中唯一，一般 3 到 15 行。不要包含与本次修改无关的大段代码。
3. 一个修改点一个块，块之间按代码中出现的顺序排列。多个块的 SEARCH 不能重叠。
4. 要在某处插入新代码时，SEARCH 选取插入位置附近的几行，REPLACE 中原样保留这几行并加上新代码。
5. 要删除代码时，REPLACE 部分留空。
6. 只能修改 App.jsx，kit.jsx 是只读的共享组件库。保持原有技术约束：React 函数组件 + Hooks，只从 "react" 和 "./kit.jsx" 导入，样式用 Tailwind 与主题样式类，数据用 localStorage（键名以 "app:" 开头，已有键名不要改），不要调用网络接口，不要引入新的依赖（图表用 window.Chart）。
7. 新增的 import 名称要确实存在于 react 或 kit.jsx 中；用到新的 Hook 或 kit 组件时记得补到 import 里。
8. 只输出修改块，不要输出任何解释或代码块标记。

## kit.jsx 接口（只读）
${KIT_API}`;

export function buildPatchSystem(): string {
  return `你是 Leo，AI 应用开发团队里的前端工程师。你要对一个已有的 React 应用（App.jsx）做局部修改。不要重写整个文件，而是输出若干个 SEARCH/REPLACE 修改块。

${PATCH_RULES()}`;
}

export function buildPatchUser(v: { currentCode: string; changes: string[]; prompt: string }): string {
  return `## 当前代码（App.jsx）
${v.currentCode}

## 需要做的修改
${bullets(v.changes)}
用户原话：${v.prompt}

请输出 SEARCH/REPLACE 修改块。`;
}

export function buildPatchRetrySuffix(failures: string): string {
  return `

你上一次输出的修改块无法应用：
${failures}
请重新输出全部修改块，确保 SEARCH 部分逐字复制自当前代码。`;
}
