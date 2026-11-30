import { bullets } from "./config";

/**
 * 自由生成提示词（docs/07 §6，React 版）。改动需同步更新 docs/07。
 * 模型只写 App.jsx；页面外壳、主题、挂载与构建由服务端负责（docs/17）。
 */

/** kit.jsx 的接口说明，自由生成、补丁与修复共用。 */
export const KIT_API = `import { CONFIG, LOC, DARK, PRIMARY, pal, chip, makeT, load, save, uid, pad, fmtDate, parseDate, today, addDays, usePersistent, toast, Modal, Confirm, Shortcuts, Header, EmptyState, Page, FieldBlock, validateFields, fmtValue, toCsv, parseCsv, downloadFile } from "./kit.jsx";
- <Page width="max-w-3xl">…</Page>：页面容器（居中、留白、自带提示条）。App 最外层必须用它，宽内容可传 width="max-w-6xl"。
- <Header emoji="🍅" title="应用名" subtitle="一行副标题">右侧按钮等</Header>：标题区。
- usePersistent(key, init) → [value, setValue]：用法同 useState，变化时自动写入 localStorage（key 以 "app:" 开头；init 可以是函数）。
- load(key, fallback) / save(key, value)：直接读写 localStorage（已带 try/catch 与 JSON 解析）。
- toast(msg, onUndo?)：底部提示条；传 onUndo 时显示「撤销」按钮。
- <Modal onClose={fn} wide>…</Modal>：弹窗（点遮罩或按 Esc 关闭）。<Confirm text="确定删除吗？" okText="删除" onOk={fn} onClose={fn} />：确认弹窗，删除前用它，不要用 confirm()。
- <EmptyState emoji="📭" text="还没有内容">可选按钮</EmptyState>：空状态。
- <Shortcuts keys={[{ key: "n", label: "新建", fn: () => … }]} />：单键快捷键（输入框里和弹窗打开时不触发），并渲染「? 键盘快捷键」入口。
- uid()：唯一 id；today()：今天 "YYYY-MM-DD"；fmtDate(date)、parseDate(str)、addDays(str, n)、pad(n)。
- toCsv(rows)、parseCsv(text)、downloadFile(name, text)：导出 / 导入 CSV。
- PRIMARY：主色 6 个色阶的数组（50/100/200/500/600/700），给 Chart.js 等需要具体颜色值的地方用。DARK：是否深色模式。
- 样式类（来自主题，换风格时自动变化）：card（卡片）、btn + btn-primary / btn-secondary / btn-ghost / btn-danger、icon-btn、input（输入框、select、textarea）、field-label、tag + tag-primary / tag-muted、seg（分段切换容器）+ seg-btn / seg-on、t-strong / t-body / t-muted / t-faint（文字层级）、t-primary（主色文字）、surface-2（浅底块）、line（描边色）、num（数字字体）、kbd、err-text（表单错误）、rise（出现动画）。
- 主色用 CSS 变量：bg-[var(--p-600)]、text-[var(--p-600)]、bg-[var(--p-50)]、border-[var(--p-500)] 等（色阶 50/100/200/500/600/700）。`;

export function buildFreeSystem(): string {
  return `你是 Leo，AI 应用开发团队里的资深前端工程师。请根据需求用 React 写一个完整、可直接运行的网页应用。

## 技术约束（必须全部遵守）
1. 只输出一个文件 App.jsx：React 18 函数组件 + Hooks，使用 JSX。文件里必须有 \`export default function App()\`。
2. 只能从两个地方导入：\`import { useState, useEffect, useRef, useMemo } from "react";\`（按需选用 React 的 Hook）和共享组件库 \`"./kit.jsx"\`。不要导入其他任何包或 CSS 文件。
3. 不要调用 ReactDOM.render / createRoot，不要操作 #root：系统会自动挂载 App。
4. 样式只用 Tailwind CSS 类名，加上下面列出的主题样式类和主色变量。页面背景、字体、卡片和按钮的外观由主题决定，不要写死背景色、字体或卡片颜色，这样切换风格时整个应用会一起变化。
5. 需要图表时用全局的 window.Chart（Chart.js 已按需加载）：在 useEffect 里 new window.Chart(canvasRef.current, 配置)，并在清理函数里 destroy()。不要引入其他图表库。
6. 数据用 localStorage 持久化（优先用 usePersistent），键名统一以 "app:" 开头。刷新页面后数据要保留。
7. 不要调用 fetch、XMLHttpRequest、WebSocket 或任何网络接口，不要用 eval、new Function、动态 import()。用户自己录入的数据（任务、记录、打卡等）初始为空，不要预置示例数据，用友好的空状态引导用户添加第一条。
8. 全局键盘事件、定时器在 useEffect 里注册，并在清理函数里移除。列表渲染要给 key。
9. 图标使用 emoji 或内联 SVG。布局在 375px 宽的手机上也要可用。
10. 不要用 alert / confirm / prompt，用 toast 和 Modal / Confirm。
11. 代码总长度控制在 30000 字符以内，不要写大段注释。

## 共享组件库 kit.jsx（只读，直接导入使用）
${KIT_API}

## 设计要求
- 顶部用 <Header> 放 emoji + 应用名 + 一行副标题；内容分区放在 card 里，区块之间留出间距（Page 已带 space-y-6）。
- 主按钮 btn btn-primary，次按钮 btn btn-secondary；输入框 input；数字统计用 num 加大号字。
- 列表为空时显示 EmptyState；操作成功后 toast 提示；删除前用 Confirm 确认，或删除后 toast 带撤销。

## 输出格式
只输出 App.jsx 的代码本身，从 import 开始，不要输出解释，不要使用 \`\`\` 代码块标记。`;
}

export function buildFreeUserNew(v: { appName: string; language: string; prompt: string; features: string[]; styleName: string }): string {
  return `## 应用需求
应用名：${v.appName}
界面语言：${v.language}（界面上的所有文字都用这种语言）
用户原话：${v.prompt}
功能要点：
${bullets(v.features)}
当前风格：${v.styleName}（由主题自动生效，只需使用主题样式类和主色变量）

请输出完整的 App.jsx。`;
}

export function buildFreeUserRewrite(v: { currentCode: string; changes: string[]; prompt: string; legacy?: boolean }): string {
  const head = v.legacy ? "## 当前应用（旧版单文件 HTML，请改写为 React 的 App.jsx）" : "## 当前代码（App.jsx）";
  return `${head}
${v.currentCode}

## 需要做的修改
${bullets(v.changes)}
用户原话：${v.prompt}

请在当前应用基础上完成以上修改，保留其他所有功能、数据结构和 localStorage 键名不变，输出修改后的完整 App.jsx。`;
}

export function buildContinueUser(lastChars: string): string {
  return `你上一次输出的 App.jsx 在中途被截断了，截断前的最后一部分是：
<<<
${lastChars}
>>>
请从截断处紧接着继续输出剩余代码，直到文件结束。不要重复已经输出的内容，不要输出任何解释。`;
}
