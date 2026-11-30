# 07 · 智能体流水线与提示词

> 这是整个项目最核心的文档。核心思想：**只用 DeepSeek Flash 这种低成本模型时，用工程手段把模型需要自由发挥的部分压到最小**。四层兜底：模板优先、多步短输出、自动修复、补丁式修改。

## 1. 角色与步骤总览

| 步骤 | 角色 | 调用方式 | 输出 | temperature | maxOutputTokens | 超时 |
|---|---|---|---|---|---|---|
| `pm` | Mia · 产品经理 | `callJson` | `PmOutput` | 0.2 | 800 | 45s |
| `config` | Leo · 工程师 | `callJson` | 模板 `APP_CONFIG` | 0.3 | 4000 | 45s |
| `free` | Leo · 工程师 | `streamCode` | 完整 App.jsx（React） | 0.5 | 16000 | 150s |
| `patch` | Leo · 工程师 | `streamCode` | SEARCH/REPLACE 块 | 0.1 | 6000 | 150s |
| `fix` | Leo（由 Iris 触发） | `streamCode` | SEARCH/REPLACE 块 | 0.1 | 6000 | 90s |
| 构建检查 | Leo 构建 / Iris 报告 | 构建沙箱（Docker 一次性容器） | `RuntimeError[]` | – | – | 20s |
| 运行时检查 | Iris · 测试员 | 浏览器 | `RuntimeError[]` | – | – | – |

## 2. 意图路由

PM 输出 `intent`，服务端再按下表**强制修正**（模型判断不可信时以规则为准）：

| 条件 | 最终 intent |
|---|---|
| 项目没有当前版本 | `new_app`（忽略模型输出） |
| 模型输出 `config_edit`，但当前版本 `config_json` 为 null（已脱离模板） | `code_patch` |
| 模型输出 `new_app` 但已有版本 | `regenerate` |
| 其他 | 采用模型输出 |

模板选择也会修正（`new_app` / `regenerate`），任一条件成立时 `templateId` 改为 null（自由生成）：
- PM 输出的 `unsupported` 不为空（用户要的功能里有模板做不到的）；
- 选了 `game`，但用户原话没有提到四种玩法（猜数字、记忆翻牌、贪吃蛇、问答测验）中的任何一种。

见 `src/lib/agent/intent.ts` 的 `templateFitsPrompt`。

各 intent 的工程师分支：

| intent | templateId | 工程师步骤 | 版本 source | 新版本 config_json |
|---|---|---|---|---|
| `new_app` / `regenerate` | 非 null | `config` → `renderTemplate` | `template` | 新配置 |
| `new_app` / `regenerate` | null | `free` | `free` | null |
| `config_edit` | 当前模板 | `config`（带当前配置） → `renderTemplate` | `config_edit` | 新配置 |
| `code_patch` | – | `patch` → `applyPatches`；失败重试 1 次；再失败走 `free`（带当前代码整页重写） | `patch`（整页重写时为 `free`） | null |

`regenerate` 时，新版本的 `parent_version_id` 仍指向当前版本（便于回滚），但内容与之无关。

### 2.1 风格路由（`src/lib/agent/style.ts`）

应用有三种内置风格（`paper` 暖纸墨色 / `pixel` 像素风 / `bright` 明亮卡片，见 [08-templates.md](08-templates.md) §2.3），也可以是"某个内置风格的形状 + 一套自定义颜色"（`custom`）。服务端用 `decideStyle` 决定本轮风格，**不依赖模型照抄**：

| 情况 | 本轮风格 |
|---|---|
| PM 输出 `style: "custom"` 且 `customTheme` 合法（用户在文字里描述了别的风格） | 自定义 |
| 新建 / 重新生成 | 用户在风格卡片上的选择（`/api/generate` 的 `style`）> PM 的内置风格 > `paper` |
| 修改 | PM 给出与当前不同的内置风格才换，否则保持当前（含自定义） |
| 工作台风格按钮（`styleOnly: true`） | 按钮选择 |

确定后：
- 模板应用：`applyStyle` 把 `theme.style` / `theme.custom` 写进配置再渲染。
- **只换风格的快速路径**：工作台按钮（`styleOnly`）或 PM 输出 `styleOnly: true` 且当前是 React 版本（模板或自由生成）时，不调用 `config` 步骤，直接 `restyle`（换外壳主题 → 重新构建），工程师消息"已切换为「X」"。按钮路径连 PM 也不调用、不计入限流，瞬间出新版本（`source=config_edit`）。
- 自由生成的 React 应用同样使用 kit 与主题样式类：换风格只换外壳主题（`restyleSource`），不调用模型；新建时风格名写进 §6.2 的提示词。`code_patch` 里顺带换风格时，补丁完成后再换外壳主题。
- 风格存在版本的 `plan_json`（`style` / `customTheme`）和模板配置的 `theme` 里，`styleOfVersion` 从这两处读回当前风格。

## 3. PM 步骤

### 3.1 输出 schema（`src/lib/agent/schemas.ts`）

```ts
import { z } from "zod";
import { TEMPLATE_IDS, THEME_COLORS } from "@/lib/templates/registry";

export const PmOutput = z.object({
  intent: z.enum(["new_app", "config_edit", "code_patch", "regenerate"]),
  templateId: z.enum(TEMPLATE_IDS).nullable(),     // null = 自由生成
  appName: z.string().min(1).max(20),
  versionLabel: z.string().min(1).max(16),
  reply: z.string().min(1).max(120),               // 对用户说的一句话
  features: z.array(z.string().max(40)).min(1).max(6),
  changes: z.array(z.string().max(80)).max(8),     // 修改类 intent 必填：给工程师的具体改动清单
  unsupported: z.array(z.string().max(60)).max(8).default([]), // 所选模板做不到的功能；不为空则改走自由生成
  language: z.enum(["zh-CN", "en"]),
  themeColor: z.enum(THEME_COLORS),
  // 风格（§2.1）。都可选，写错时 .catch(undefined) 丢弃而不是让整次输出失败，由服务端补齐
  style: z.enum(["paper", "pixel", "bright", "custom"]).optional().catch(undefined),
  customTheme: CustomThemeSchema.optional().catch(undefined),   // 见 08 §2.3
  styleOnly: z.boolean().optional().catch(undefined),           // 这次只换风格
});
export type PmOutput = z.infer<typeof PmOutput>;
```

`TEMPLATE_IDS = ["todo","ledger","form","kanban","landing","dashboard","game","crud"] as const`；
`THEME_COLORS = ["indigo","blue","sky","teal","emerald","amber","orange","rose","violet","slate"] as const`。

### 3.2 System 提示词（`src/lib/agent/prompts/pm.ts`）

`{{TEMPLATE_CATALOG}}` 由 registry 生成（每个模板一行：`- <id>：<名称>。适合：<适合>。不适合：<不适合>`，内容见 [08-templates.md](08-templates.md) §3 的"选择规则"列）。

```text
你是 Mia，一个 AI 应用开发团队里的产品经理。用户会用一句话描述想要的小型网页应用，或者对已有应用提出修改意见。你的任务是理解需求，做出决策，并以 JSON 格式输出给工程师。

## 团队能力边界
- 团队交付的是 React 单页前端小应用（构建后为单个 HTML 文件），数据保存在浏览器 localStorage。
- 不能做：后端服务、用户登录、支付、调用外部 API、实时多人协作、上传文件到服务器。用户提到这些时，用本地模拟的方式实现核心体验，并在 reply 里用一句话说明。

## 可用模板
模板做出来的应用质量最稳定，但模板只能做"能做"里列出的东西。选模板前，把用户提到的每个功能和界面要求逐条对照"能做 / 做不到"：
- 全部都在"能做"范围内，才选这个模板；
- 只要有一条模板做不到（例如 2048、日历视图、计时器、数值累计统计），templateId 必须填 null（自由生成），并把做不到的功能写进 unsupported。
不要为了套模板删掉或替换用户要的功能。
{{TEMPLATE_CATALOG}}

## 判断 intent
- new_app：项目还没有应用（"当前应用"为空）。
- config_edit：当前应用基于模板，并且这次修改只涉及该模板配置能表达的内容（标题、文案、颜色、字段、分类、列、示例数据、开关项等）。
- code_patch：修改超出模板配置能力（新增按钮功能、改交互逻辑、改布局细节），或者当前应用已经不是模板应用。
- regenerate：用户想要的是一个完全不同的应用。

## 风格
所有模板都支持三种内置风格：
{{STYLE_CATALOG}}
- 新建应用时，style 使用"用户选择的风格"。
- 用户在需求文字里明确要了别的风格（例如"赛博朋克""森系""极简黑白""复古报纸色"），style 填 custom，并在 customTheme 里给出一套颜色：name 风格名（不超过 12 字）、base 形状基底（paper 柔和圆角 / pixel 硬边框像素 / bright 大圆角）、bg 页面背景、surface 卡片背景、text 主要文字、accent 强调色，颜色都写 #RRGGBB；可选 font（sans / serif / mono / pixel）。文字和背景要有足够对比度。
- 修改应用时保持当前风格，除非用户要求换风格。如果这次只是换风格、不改其他内容，styleOnly 填 true（模板应用 intent 用 config_edit）。
- 用户要的风格必须改变页面结构才能做到（例如"报纸式多栏排版""3D 立体场景"），颜色和字体表达不了时，新建应用的 templateId 填 null，并把风格要求写进 features。

## 输出要求
只输出一个 JSON 对象，不要输出任何其他文字。字段：
- intent：上面四种之一
- templateId：模板 id 或 null。config_edit 时必须等于当前模板；code_patch 时填当前模板或 null
- unsupported：new_app / regenerate 时，用户要求里所选模板做不到的功能，没有则为空数组；不为空时 templateId 必须是 null
- appName：应用名，不超过 20 个字，和用户语言一致
- versionLabel：这一版的简短名称，不超过 16 个字，例如"初版习惯打卡""主色改为绿色"
- reply：你对用户说的一句话，不超过 120 字，说明你理解的需求和团队打算怎么做，语气友好专业
- features：这个应用的核心功能点，1 到 6 条，每条不超过 40 字
- changes：修改类 intent 时，给工程师的具体改动清单，每条一个可执行的改动；new_app 时为空数组
- language：用户使用的语言，zh-CN 或 en
- themeColor：主色，从 indigo, blue, sky, teal, emerald, amber, orange, rose, violet, slate 中选，按应用气质选择；修改时保持当前主色，除非用户要求改色
- style：paper、pixel、bright 或 custom，规则见"风格"
- customTheme：只有 style 为 custom 时填写，否则省略
- styleOnly：这次只换风格时为 true，否则省略或 false

## JSON 示例
{"intent":"new_app","templateId":"todo","appName":"每日习惯打卡","versionLabel":"初版习惯打卡","reply":"好的，我会做一个习惯打卡应用：添加习惯、每天打卡、显示连续天数和近 7 天完成情况。","features":["添加和删除习惯","每天一键打卡","连续打卡天数","最近 7 天完成情况"],"changes":[],"unsupported":[],"language":"zh-CN","themeColor":"emerald","style":"paper"}

用户要求自定义风格时 customTheme 的示例：
{"name":"赛博朋克","base":"bright","bg":"#0b0b1a","surface":"#15152e","text":"#e6f1ff","accent":"#ff2bd6","font":"mono"}
```

`{{STYLE_CATALOG}}` 由 `STYLE_META` 生成（每种风格一行：`- <id>：<名称>，<描述>`）。

### 3.3 User 提示词

```text
## 当前应用
{{CURRENT_APP}}

## 最近对话
{{RECENT_MESSAGES}}

## 用户这次的需求
{{PROMPT}}

## 用户选择的风格        ← 仅新建时用户选了风格卡片，或工作台风格按钮（自由生成应用）时出现
{{PICKED_STYLE}}         （如 "pixel（像素风）"）

请输出 JSON。
```

- `{{CURRENT_APP}}`：无当前版本时为"（空）"。有时为：
  ```
  应用名：<project.title>
  模板：<templateId 或 "无（自由生成或已脱离模板）">
  功能：<plan.features 用 "；" 连接>
  当前配置（JSON）：<config_json，最多 3000 字符，超出截断并注明>   ← 仅模板版本
  当前风格：<"bright（明亮卡片）" 或 "custom：赛博朋克">                ← 能读出风格时
  ```
- `{{RECENT_MESSAGES}}`：最近 6 条 user 消息和 pm 消息的 content，格式 `用户：…` / `Mia：…`，每条最多 200 字。无则"（无）"。

### 3.4 PM 之后服务端做的事

1. 按 §2 修正 intent。
2. 若为 `new_app`/`regenerate` 且 `templateId` 非 null，但需求里出现明显的自由生成信号（模型可能误选），**不做额外判断**，信任模型。
3. 更新 PM 消息：`status=done`，`content=reply`，`meta=PmOutput`。
4. 首轮且 `title_locked=0`：`projects.title = appName`，发 `project` 事件。

## 4. `callJson`：结构化输出的统一封装（`src/lib/llm/call.ts`）

```ts
async function callJson<T>(opts: {
  step: "pm" | "config";
  schema: z.ZodType<T>;
  system: string;
  prompt: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  signal: AbortSignal;            // 请求的 abort signal
  ctx: { projectId: string; turnId: string };
}): Promise<T>
```

算法：
1. `signal = AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])`。
2. 调用 `generateObject({ model, schema, system, prompt, temperature, maxOutputTokens, abortSignal: signal, maxRetries: 2 })`。（`maxRetries` 处理网络错误、429、5xx，SDK 自带指数退避。）
3. 成功 → 记录 `llm_calls`（usage 从结果读取）→ 返回。
4. 捕获 `NoObjectGeneratedError` 或 zod 错误：取原始文本 `err.text`，用 `extractJson(text)` 提取（去掉 ```json 围栏，取第一个 `{` 到与之匹配的最后一个 `}`），`JSON.parse` 后 `schema.safeParse`。成功则返回。
5. 仍失败 → 第 2 次尝试：在 prompt 末尾追加
   ```text
   
   你上一次的输出没有通过校验，错误如下：
   {{ZOD_ISSUES}}（最多 5 条，格式 "path: message"）
   请只输出修正后的完整 JSON 对象。
   ```
6. 再失败 → 抛出 `AppError("LLM_BAD_OUTPUT")`。
7. 超时 → `AppError("LLM_TIMEOUT")`；用户取消 → `AppError("ABORTED")`（内部码，不发 error 事件，按"已停止"处理）；其他 API 错误 → `AppError("LLM_ERROR")`。

> 实现说明：实际代码用 `generateText` + `response_format: json_object`（`deepseekFetch` 对非流式请求补上）+ `extractJson` + zod 校验实现上述算法，没有用 `generateObject`（模板 schema 含 refine/default，转 JSON Schema 不可靠）。重试语义不变，见 README"设计说明"。

实现时第一次联调需打印一次实际请求体，确认 `response_format` 为 `{"type":"json_object"}` 且含 `thinking: {type: "disabled"}`。若 SDK 未发送 `response_format`，在 `deepseekFetch` 中对没有 `stream: true` 且没有 `response_format` 的请求补上 `response_format: { type: "json_object" }`。

## 5. 模板配置步骤（`config`）

### 5.1 System 提示词（`src/lib/agent/prompts/config.ts`）

`{{CONTRACT}}` 是该模板的配置说明（[08-templates.md](08-templates.md) §4 中对应模板的 TypeScript 类型定义原文，存放在 `templates/<id>/contract.ts.txt`）；`{{EXAMPLE}}` 是 `templates/<id>/example.json` 的内容。

```text
你是 Leo，AI 应用开发团队里的前端工程师。你正在使用团队的"{{TEMPLATE_NAME}}"模板制作应用。模板的页面代码已经写好，你只需要输出一份 JSON 配置 APP_CONFIG，模板会根据它渲染出完整应用。

## APP_CONFIG 的类型定义
{{CONTRACT}}

## 一个完整的 JSON 示例（仅供参考格式，内容要按需求重写）
{{EXAMPLE}}

## 规则
1. 只输出一个 JSON 对象，不要输出任何其他文字或代码块标记。
2. 严格遵守类型定义：字段名、枚举值、数组长度、字符串长度都不能超出限制。
3. 所有界面文案使用 {{LANGUAGE}}，文案要具体、贴合用户场景，不要出现"示例""Lorem ipsum"之类的占位词。
4. 新建应用时，seed 开头的字段一律输出空数组 []：应用从空白状态开始，由用户自己添加数据；空状态文案（如 emptyText）要写清楚下一步该做什么。
5. theme.primary 使用 {{THEME_COLOR}}。
6. 字段 key 只用小写英文字母开头的 camelCase，例如 dueDate、amount。
7. theme.style 和 theme.custom（风格）由系统根据用户选择填写：新建时省略，修改时照抄当前值。
```

### 5.2 User 提示词

新建（`new_app`/`regenerate`）：

```text
## 应用需求
应用名：{{APP_NAME}}
用户原话：{{PROMPT}}
功能要点：
{{FEATURES}}  （每行 "- " 开头）

请输出 APP_CONFIG JSON。
```

修改（`config_edit`）：

```text
## 当前 APP_CONFIG
{{CURRENT_CONFIG}}

## 需要做的修改
{{CHANGES}}  （每行 "- " 开头）
用户原话：{{PROMPT}}

请在当前配置的基础上完成以上修改，没提到的部分保持不变（包括示例数据），输出修改后的完整 APP_CONFIG JSON。
```

### 5.3 之后

`schema` 用该模板的 zod schema（`src/lib/templates/schemas.ts`）。校验通过 → 新建时 `stripSeedData` → `applyStyle(config, style)`（§2.1）→ `templateSource(templateId, config)` 得到 React 源码（`templates/<id>/App.jsx` + `templates/_shared/kit.jsx`，配置与主题进外壳）→ 构建沙箱（§9）→ 入库。修改配置时沿用当前版本的文件（App.jsx 可能被补丁改过），只换外壳。工程师消息 `kind=engineer_config`，`meta={templateId, config}`。

## 6. 自由生成步骤（`free`）

生成物是 **React 18 应用**：模型只写 `App.jsx`，从 `"react"` 和只读的共享组件库 `"./kit.jsx"` 导入；构建沙箱用 esbuild 打包成单文件页面（[17-react-build-sandbox.md](17-react-build-sandbox.md)）。自由生成的应用与模板应用共用 kit 与主题系统，因此"换风格"对两者都只换外壳、不调用模型。

### 6.1 System 提示词（`src/lib/agent/prompts/free.ts`）

kit 接口说明（`KIT_API`）与补丁提示词共用。

```text
你是 Leo，AI 应用开发团队里的资深前端工程师。请根据需求用 React 写一个完整、可直接运行的网页应用。

## 技术约束（必须全部遵守）
1. 只输出一个文件 App.jsx：React 18 函数组件 + Hooks，使用 JSX。文件里必须有 `export default function App()`。
2. 只能从两个地方导入：`import { useState, useEffect, useRef, useMemo } from "react";`（按需选用 React 的 Hook）和共享组件库 `"./kit.jsx"`。不要导入其他任何包或 CSS 文件。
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
import { CONFIG, LOC, DARK, PRIMARY, pal, chip, makeT, load, save, uid, pad, fmtDate, parseDate, today, addDays, usePersistent, toast, Modal, Confirm, Shortcuts, Header, EmptyState, Page, FieldBlock, validateFields, fmtValue, toCsv, parseCsv, downloadFile } from "./kit.jsx";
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
- 主色用 CSS 变量：bg-[var(--p-600)]、text-[var(--p-600)]、bg-[var(--p-50)]、border-[var(--p-500)] 等（色阶 50/100/200/500/600/700）。

## 设计要求
- 顶部用 <Header> 放 emoji + 应用名 + 一行副标题；内容分区放在 card 里，区块之间留出间距（Page 已带 space-y-6）。
- 主按钮 btn btn-primary，次按钮 btn btn-secondary；输入框 input；数字统计用 num 加大号字。
- 列表为空时显示 EmptyState；操作成功后 toast 提示；删除前用 Confirm 确认，或删除后 toast 带撤销。

## 输出格式
只输出 App.jsx 的代码本身，从 import 开始，不要输出解释，不要使用 ``` 代码块标记。
```

### 6.2 User 提示词

新建：

```text
## 应用需求
应用名：{{APP_NAME}}
界面语言：{{LANGUAGE}}（界面上的所有文字都用这种语言）
用户原话：{{PROMPT}}
功能要点：
- {{FEATURES}}
当前风格：{{STYLE_NAME}}（由主题自动生效，只需使用主题样式类和主色变量）

请输出完整的 App.jsx。
```

`{{STYLE_NAME}}` 是风格的中文名（`styleName(style)`）；具体的颜色、字体、圆角由外壳里的主题样式生效，模型只需使用主题样式类。

整体重写（补丁两次失败后的降级；或旧版单文件 HTML 应用的 `code_patch`，此时"当前代码"是旧 HTML，提示改写为 React）：

```text
## 当前代码（App.jsx）
{{CURRENT_CODE}}

## 需要做的修改
- {{CHANGES}}
用户原话：{{PROMPT}}

请在当前应用基础上完成以上修改，保留其他所有功能、数据结构和 localStorage 键名不变，输出修改后的完整 App.jsx。
```

### 6.3 流式与截断处理（`streamCode`）

1. `streamText({ model, system, prompt, temperature, maxOutputTokens, abortSignal })`，增量节流后发 `code_delta`。
2. 结束后 `extractJsx(buffer)`（`src/lib/agent/extract.ts`）：有 ``` 代码块时取第一个代码块内容；起点为第一行 `import` / `export` / `const` / `function` / `let`；必须包含 `export default`，否则 `LLM_BAD_OUTPUT`。
3. `finishReason === "length"`：续写 1 次，user 为：
   ```text
   你上一次输出的 App.jsx 在中途被截断了，截断前的最后一部分是：
   <<<
   {{LAST_1500_CHARS}}
   >>>
   请从截断处紧接着继续输出剩余代码，直到文件结束。不要重复已经输出的内容，不要输出任何解释。
   ```
   拼接时去掉重叠（N 从 200 往下试到 10）。续写仍被截断 → `LLM_TRUNCATED`。

## 7. 补丁步骤（`patch`）

### 7.1 补丁格式

```
<<<<<<< SEARCH
（从当前代码中逐字复制的连续若干行）
=======
（替换后的内容）
>>>>>>> REPLACE
```

### 7.2 System 提示词（`src/lib/agent/prompts/patch.ts`）

```text
你是 Leo，AI 应用开发团队里的前端工程师。你要对一个已有的 React 应用（App.jsx）做局部修改。不要重写整个文件，而是输出若干个 SEARCH/REPLACE 修改块。

## 修改块格式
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
import { CONFIG, LOC, DARK, PRIMARY, pal, chip, makeT, load, save, uid, pad, fmtDate, parseDate, today, addDays, usePersistent, toast, Modal, Confirm, Shortcuts, Header, EmptyState, Page, FieldBlock, validateFields, fmtValue, toCsv, parseCsv, downloadFile } from "./kit.jsx";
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
- 主色用 CSS 变量：bg-[var(--p-600)]、text-[var(--p-600)]、bg-[var(--p-50)]、border-[var(--p-500)] 等（色阶 50/100/200/500/600/700）。
```

### 7.3 User 提示词

```text
## 当前代码（App.jsx）
{{CURRENT_CODE}}

## 需要做的修改
- {{CHANGES}}
用户原话：{{PROMPT}}

请输出 SEARCH/REPLACE 修改块。
```

### 7.4 补丁解析与应用（`src/lib/agent/patch.ts`）

```ts
type Patch = { search: string; replace: string };
type ApplyResult =
  | { ok: true; html: string; applied: number }
  | { ok: false; failures: { index: number; reason: "not_found" | "ambiguous" | "parse" }[] };

export function parsePatches(text: string): Patch[];
export function applyPatches(code: string, patches: Patch[]): ApplyResult;
```

- 解析正则：`/<<<<<<< SEARCH\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n?>>>>>>> REPLACE/g`。一个块都解析不出 → `failures=[{index:0, reason:"parse"}]`。
- 逐块按顺序应用到不断更新的 App.jsx 上：精确匹配（唯一则替换，多次则 `ambiguous`）；精确 0 次时按行 `trim()` 宽松匹配。
- 任一块失败 → 整体失败（不部分应用）。补丁只作用于 App.jsx，kit.jsx 不可修改。

### 7.5 失败处理

1. 第 1 次失败：重试 `patch` 一次，user 提示词末尾追加失败原因（"第 N 个块：SEARCH 内容在代码中找不到 / 出现了多次 / 格式无法解析"）。
2. 第 2 次仍失败：走 §6 的"整体重写"，工程师消息 `meta.fallback = "rewrite"`，content 末尾加"（局部修改未成功，已整体重写）"。重写只换 App.jsx，外壳（标题、主题、模板配置）沿用当前版本。
3. 补丁成功后的代码同样经过构建沙箱（§9）。
4. 模板应用被打过补丁后仍保留 `templateId` 与配置：之后的 `config_edit` 沿用改过的 App.jsx。

## 8. 修复步骤（`fix`）

### 8.1 System 提示词（`src/lib/agent/prompts/fix.ts`）

与 §7.2 相同的格式规则（`PATCH_RULES`，含 kit 接口），开头换成：

```text
你是 Leo，AI 应用开发团队里的前端工程师。测试员 Iris 在构建或运行 React 应用时发现了问题，你需要用最小的修改修复它们。不要重写整个文件，而是输出若干个 SEARCH/REPLACE 修改块。修复时不要删除功能，不要改变界面设计。
```

### 8.2 User 提示词

```text
## 当前代码（App.jsx）
{{CURRENT_CODE}}

## 测试员发现的问题
{{ERRORS}}

## 报错位置附近的代码（带行号，仅供定位，SEARCH 中不要包含行号）
{{EXCERPTS}}

请输出 SEARCH/REPLACE 修改块来修复以上问题。
```

- `{{ERRORS}}`：每条 `- [type] message（App.jsx 第 line 行，第 col 列）`，最多 5 条，按 message 去重。位置在只读文件（kit.jsx）里时追加"出错位置在只读文件里，请检查 App.jsx 中调用它的方式"。
- React 生产包的压缩报错（`Minified React error #31` 等）换成中文说明（`explainReactError`，覆盖 #31/#130/#152/#185/#300/#301/#310/#321）。
- `{{EXCERPTS}}`：只取 App.jsx 里的报错位置，`line±8` 行，格式 `  123 | 代码`，重叠区间合并；没有时为"（无行号信息）"。
- **行号来源**：构建错误由 esbuild 直接给出文件与行号；运行时报错的位置是构建产物 HTML 的行列，服务端用版本里存的 source map（`build_json`）映射回 `App.jsx` 的行列（`mapRuntimeErrors`，`src/lib/build/sourcemap.ts`）。只有调用栈时从栈里取第一个非 vendor 帧；落在外壳里的位置去掉行号。注入的 runtime 脚本仍不得引入换行（[09-preview-runtime.md](09-preview-runtime.md) §3）。

### 8.3 修复失败

补丁应用失败重试 1 次；仍失败、或修复后构建不通过 → 本轮修复失败，抛 `PATCH_FAILED`，客户端视为该轮已用，按预算决定下一轮或放弃。**修复不走整体重写**。旧版单文件 HTML 版本没有源码，运行时修复直接 `PATCH_FAILED`（提示重新生成）。

## 9. 构建与源码检查（`src/lib/build/`，替代原来的 HTML 静态检查）

```ts
export async function buildApp(src: AppSource, signal?: AbortSignal): Promise<BuildOutcome>
// { ok: true, html, meta: { bundleLine, bundleLines, map, sandbox, stats } } | { ok: false, errors, sandbox, stats }
```

1. **源码静态检查**（`source-check.ts`，只检查可修改的文件）：去掉字符串和注释后，`fetch(`、`XMLHttpRequest`、`WebSocket`、`eval(`、`new Function`、动态 `import(`、`createRoot` / `ReactDOM.render` 都拦下，带行号，`type: "static"`。
2. **构建沙箱**：esbuild 打包（只允许导入 `react` 与 `./kit.jsx`，其他导入报错带行号），在一次性 Docker 容器里执行（无网络、只读根文件系统、内存 / CPU / 进程数上限、超时），详见 [17-react-build-sandbox.md](17-react-build-sandbox.md)。语法错误等返回 `构建失败：…`（`type: "static"`，带 `file` / `line` / `col`）。
3. 用到 `window.Chart` / `new Chart(` 时外壳自动引入 Chart.js。

构建失败的处理（`buildQa`）：本 turn 修复预算（`FIX_BUDGET` = 4）有剩余时，Iris 发 `qa_report`（`phase: "static"`），Leo 执行一轮 `fix`，然后重新构建；预算用尽或补丁失败仍不通过 → 版本以 `status=error` 入库（页面为"构建失败"说明页），有 ok 版本则回退。每次构建都有一条 `engineer_build` 消息，meta 为沙箱信息（`docker` / `local`、镜像、资源限制、耗时、产物大小），前端在工程师卡片里展示。

## 10. 服务端 turn 编排（`src/lib/agent/pipeline.ts`）

```ts
export async function runTurn(input, emit, msg) {
  // 0. 工作台风格按钮：React 版本只换外壳主题（模板应用同时更新配置），不调用模型（§2.1）
  if (input.styleOnly && input.style && canRestyle) return restyleDeliver(...);

  // 1. PM：callJson → normalizeIntent → decideStyle → 模板拒绝规则（templateRejection）
  //    PM 判断只换风格时同样 restyleDeliver

  // 2. 工程师：得到 AppSource { files: { "App.jsx", "kit.jsx" }, shell, editable }
  if (新建且有模板 || config_edit)  source = generateConfig(...)       // 配置两次不合法 → 降级自由生成
  else if (code_patch && 当前是 React) source = patchWithRetry(...)    // 两次失败 → 整体重写
  else if (code_patch && 旧版 HTML)   source = generateFreeApp({ currentCode: html, legacy: true })
  else                                source = generateFreeApp(...)

  // 3. 构建沙箱 + Iris：buildQa（构建失败 → fix → 重新构建，共享 FIX_BUDGET）
  const qa = await buildQa(env, source, 0, msg, emit);

  // 4. 入库：versions.html = 构建产物，files_json = 源码与外壳，build_json = 构建元数据（含 source map）
  return deliverVersion({ source: qa.source, built: qa.built, errors: qa.errors, fixRoundsUsed: qa.rounds, ... });
}

export async function runFix(input, emit, msg, qaMsgId) {
  errors = mapRuntimeErrors(input.errors, version.build)   // 运行时位置 → App.jsx 行号
  r = fixOnce(...); b = buildApp(r.source)                 // 补丁或构建失败 → PATCH_FAILED
  return deliverVersion({ versionSource: "fix", ... });
}
```

异常处理（`guardTurn`）：`ABORTED` → running 消息置 `stopped` 并插入"已停止"；`AppError` → running 消息置 `error`、插入系统错误消息、发 `error`；未知异常按 `INTERNAL`；`finally` 释放锁。

## 11. 客户端 QA 与自动修复（`src/hooks/useAutoFix.ts`）

流程不变：等待 iframe 的 `atoms:ready`（最长 25 秒）→ 合并错误、过滤噪声、空白页算一条错误 → 无错误 `status=ok`；有错误且未用尽 `FIX_BUDGET` → `POST /api/fix`；用尽或修复失败 → `status=error`，有 ok 版本则回退。runtime 现在也会上报 `console.error(Error)` 的 message 与调用栈（React 错误边界走这里），服务端按 §8.2 映射回 App.jsx。

## 12. LLM_MOCK 模式（`src/lib/llm/mock.ts`）

`LLM_MOCK=1` 时：
- `callJson("pm")`：根据 prompt 关键词返回固定 `PmOutput`（看板 / 记账 / 游戏 / 改色 / 导出 / 风格切换等，规则同前）。
- `callJson("config")`：返回 `templates/<id>/example.json`（config_edit 时把 theme.primary 改成 PM 的 themeColor）。
- `streamCode("free")`：分段输出 `tests/fixtures/llm/free.jsx`（使用 kit 的番茄专注钟）。
- `streamCode("patch")`：返回 `tests/fixtures/llm/patch.txt`（在待办模板 App.jsx 的 `<Shortcuts keys={keys} />` 前插入"导出"按钮）。
- `streamCode("fix")`：返回删除当前代码中报错行的补丁。
- 提示词含 `#broken`：自由生成输出 `tests/fixtures/llm/broken.jsx`，能通过构建，但组件渲染时调用 `undefinedFunctionCall()`，运行时抛 `ReferenceError`（错误边界显示兜底界面并上报 1 条错误）；mock 的 fix 删除这一行。
- 提示词含 `#broken-hard`：同上（`broken-hard.jsx`），mock 的 fix 返回 SEARCH 不存在的补丁，用于测试"修复失败 → 回退"。先匹配 `#broken-hard` 再匹配 `#broken`。
- 每次 mock 调用人为延迟 300ms。

## 13. 成本估算（写入 README）

以模板路径为例：PM 输入约 1.5k token、输出约 0.2k；配置输入约 2.5k、输出约 1k。合计约 4k 输入 + 1.2k 输出 ≈ $0.0006 + $0.0007 ≈ **$0.0013/次**（非高峰价）。自由生成约 3k 输入 + 8k 输出 ≈ **$0.005/次**。`scripts/usage-report.ts` 从 `llm_calls` 汇总实际用量与费用。
