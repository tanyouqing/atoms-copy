# Atoms Demo

[![CI](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml)

用一句话描述你的应用，一支可见的 AI 团队（产品经理 Mia、工程师 Leo、测试员 Iris）在几十秒内交付一个可交互、可分享的单页应用。


## 在线体验

- 在线链接：`http://118.196.109.22/`
- 推荐试玩：
  1. 点首页示例"习惯打卡"，生成后说"把主色改成橙色，标题改成喝水小助手"
  2. "做一个跑步数据仪表盘，展示本月跑量、配速趋势和每周对比"
  3. "做一个番茄钟，25 分钟专注 5 分钟休息，有提示音"（自由生成路径，代码会流式出现）


## 功能一览

| 功能 | 状态 | 说明 |
|---|---|---|
| F1 首页需求输入 | ✅ | 输入框 + 4 个示例 + 我的项目 |
| F2 创建项目并进入工作台 | ✅ | 跳转后自动开始生成 |
| F3 工作台双栏 | ✅ | 桌面可拖拽分栏；手机"对话 / 预览"分段切换 |
| F4 多智能体流式生成 | ✅ | 三张角色卡片实时更新；自由生成时代码流式出现 |
| F5 沙箱实时预览 | ✅ | `sandbox` 不含 `allow-same-origin`；数据经垫片持久化 |
| F6 追问修改 | ✅ | 配置修改 / 代码补丁 / 重新生成三条路径 |
| F7 数据持久化 | ✅ | SQLite；刷新后对话、卡片、版本、预览完整恢复 |
| F8 我的项目 | ✅ | 打开、重命名、删除 |
| F9 错误与加载状态 | ✅ | 超时 / 格式错误 / 断网 / 限流都有中文提示和"重试" |
| F10 防滥用 | ✅ | 访客、IP、全站三级滚动 24 小时限流 |
| E1 智能体团队 + 自动修复 | ✅ | 静态检查 + 浏览器运行时检查，最多 4 轮修复，失败回退 |
| E2 版本时间线与回滚 | ✅ | 查看任意版本（只读），一键恢复 |
| E3 公开分享链接 | ✅ | `/share/<id>`，支持 `?v=<seq>` |
| E4 下载 HTML | ✅ | 单文件，双击即可运行 |
| E5 手动"让测试员修复" | ✅ | 预览底部错误条 |
| E6 恢复码 | ✅ | 首页右上角，换设备找回项目 |
| X1 Remix | ❌ | 时间优先给主流程 |
| X2 预览设备切换 | ✅ | 桌面 / 手机宽度 |
| X3 代码可编辑 | ❌ | 只读查看 + 复制；编辑后需要重新走 QA，留作后续 |
| X4 风格主题 | ✅ | 暖纸墨色 / 像素风 / 明亮卡片三套，生成前在首页选，生成后一键切换（不调用模型）；也可以用文字描述别的风格，如"赛博朋克" |

## 实现思路

```
浏览器                                     服务器（Docker Compose）
┌─────────────────────────────┐          ┌──────────────────────────────────────┐
│ 首页 / 工作台 / 分享页 (React) │  HTTP    │ nginx :80                              │
│ 预览 iframe（sandbox）        │ ───────▶ │   └─▶ app :3000 (Next.js standalone)   │
│   └─ 注入的 runtime 脚本      │   SSE    │        ├─ Route Handlers (/api/*)      │
│      ├ 报错 → postMessage    │ ◀─────── │        ├─ 智能体流水线 (src/lib/agent)  │
│      └ storage → postMessage │          │        ├─ 模板渲染 (templates/*)        │
└─────────────────────────────┘          │        └─ SQLite (./data/app.db)        │
                                         └──────────────┬───────────────────────┘
                                                        ▼ DeepSeek API (deepseek-flash)
```

一次生成：**Mia**（结构化 JSON：意图、模板、功能点）→ **Leo**（填模板配置 / 自由生成整页 / SEARCH-REPLACE 补丁）→ **Iris**（服务端静态检查 + 浏览器里加载后收集运行时报错 → 自动修复 ≤ 4 轮 → 仍失败回退到上一个通过的版本）。

- 生成物是**单文件 HTML**：预览秒开、零构建失败、预览不占服务器资源。
- 编排：Vercel AI SDK（`generateText` / `streamText`）+ 手写 TypeScript 状态机（`src/lib/agent/pipeline.ts`）。每一步都写 `messages` 表并通过 SSE 推给前端，UI 卡片完全由消息驱动，所以刷新后能原样恢复。
- 运行时 QA 发生在浏览器：iframe 里注入的 runtime 上报 `ready` 和报错，`useAutoFix` 决定通过、修复还是放弃；放弃时服务端在同一事务里回退。

## 关键取舍

**1. 低成本模型下的质量策略（重点）。** 只用 DeepSeek Flash，用四层工程手段兜底，而不是指望模型一次写对：

- **模板优先**：8 个精修模板（待办、记账、表单、看板、落地页、仪表盘、小游戏、记录管理），模型只输出几 KB 的 JSON 配置 → 解决"低成本模型写长代码不稳定"；代价是多样性受限，模板外的需求走自由生成。
- **多步短输出**：PM 与配置都是小 JSON，zod 校验，失败时把校验错误喂回去重试一次 → 格式错误自动恢复。新建时配置两次都不合法，降级为自由生成，保证主流程有结果。
- **自动修复闭环**：静态检查（结构、外链白名单、`vm.Script` 语法检查）+ 运行时报错回传，报错行号与存储 HTML 一致（runtime 注入不加换行），修复提示词带行号片段；最多 4 轮，失败回退 → 用户永远不会停在一个坏版本上。
- **一套模板 × 多套主题**：颜色、字体、圆角、阴影全部是 CSS 变量，每种风格是一组变量值（`src/lib/templates/themes.ts`），配置里只多一个 `theme.style` → 模型只需要选一个词，8 个模板不用维护三份；用户描述的其他风格由 PM 输出一组颜色，服务端做对比度修正后套在模板上。换风格是纯渲染，不花 token。
- **补丁式修改**：SEARCH/REPLACE，精确匹配失败时按行宽松匹配；失败重试一次，再失败才整页重写 → 输出更短更快，不丢已有内容。
- 结论：在成本约束下，用工程手段换稳定性，比依赖模型能力更可控。成本估算：模板路径约 4k 输入 + 1.2k 输出 ≈ **$0.0013/次**，自由生成约 **$0.005/次**（非高峰价）；实际数据用 `npm run usage` 从 `llm_calls` 汇总（待线上跑过真实流量后贴入）。

**2. 单文件 HTML vs 多文件工程（WebContainer）**：单文件可以直接 `srcdoc` 渲染、做静态检查和行号定位；代价是规模上限约 3 万字符。

**3. 增量编辑 vs 整页重写**：意图由 PM 判断，再按规则强制修正（无版本 → 新建；已脱离模板的"改配置" → 补丁），模板应用改配置、其余打补丁。

**4. 匿名访客 ID + 恢复码 vs 登录**：评审打开即用；恢复码就是访客 ID，可在另一台设备找回项目。

**5. 沙箱边界**：iframe 永不加 `allow-same-origin`；opaque origin 下 `localStorage` 不可用，runtime 用垫片把数据 `postMessage` 回父页面，按项目存储，刷新后仍在。父页面只接受本次渲染随机 channel 的消息。

**6. 自有服务器 + Docker Compose vs Serverless**：流式生成可达数十秒，不受函数时长限制；Nginx 对 `/api/` 关闭缓冲，服务端每 15 秒发 SSE ping。

**7. SQLite vs Postgres**：单机零运维，数据是一个挂载卷里的文件；Drizzle 迁移到 Postgres 改动很小。

**8. 手写状态机 vs LangGraph / Mastra**：三步流程手写更透明，状态全在 `messages` 表；步骤变多或需要断点续跑时再迁移。

## 与 Atoms 的对比

参考 [atoms.dev](https://atoms.dev) 的核心体验做了"最小但完整"的一条链路，其余能力是在 6–8 小时和低成本模型约束下**有意不做**的，列入后续规划。

| 能力 | Atoms | 本 Demo |
|---|---|---|
| 自然语言 → 可运行应用 + 实时预览 | ✅ | ✅ 单文件 HTML，沙箱 iframe 秒开 |
| 可见的多智能体团队 | ✅ 团队负责人、产品、架构、工程、数据分析、研究等多个角色 | ✅ 精简为 3 个：Mia 产品经理、Leo 工程师、Iris 测试员（多了"测试员自动修复"这一环） |
| 对话式继续修改 | ✅ | ✅ 改配置 / SEARCH-REPLACE 补丁 / 整页重写三条路径 |
| 版本历史与回滚 | ✅ | ✅ 时间线查看任意版本，一键恢复 |
| 分享 / 导出 | ✅ 发布上线、导出代码 | ✅ 公开分享链接 + 下载单文件 HTML |
| 风格选择 | 通过对话描述 | ✅ 4 种风格（含文字描述自定义），切换不花 token |
| 免注册即用 | ❌ 需注册登录 | ✅ 匿名访客 + 恢复码 |
| 生成应用自带后端 / 数据库 / 登录 / 支付（Atoms Cloud、Supabase、Stripe） | ✅ | ❌ 数据只在浏览器端持久化 |
| 一键部署、自定义域名、SEO | ✅ | ❌ 只提供分享页 |
| 深度调研智能体、竞速模式（多模型并行择优） | ✅ | ❌ |
| 多文件工程（React 等框架）、代码在线编辑 | ✅ | ❌ 单文件、代码只读 |
| 团队协作、计费与订阅 | ✅ | ❌ |

取舍逻辑：评审最先感受到的是"一句话 → 一个能用的东西"，所以把时间全部押在这条主流程的**稳定性**上（模板优先、校验重试、自动修复、失败回退），而不是铺开功能面。后端、部署、调研、竞速这几项每一项都是一个独立子系统，且都会放大低成本模型的不稳定性，放进 6–8 小时只会让主流程变脆。

## 后续规划

1. WebContainer 多文件 React 工程：突破单文件规模上限。
2. 把高质量的自由生成结果沉淀为新模板：数据飞轮。
3. 点选编辑：在预览里点元素直接提修改，补丁定位更准。
4. 竞速模式：同一需求多模型并行，用户择优。
5. 生成应用自带后端与数据库（类 Atoms Cloud）。
6. 迁移到 LangGraph 做可恢复长流程；配置域名与 HTTPS。
7. 一键部署到独立子域名、团队协作与计费（对齐 Atoms 的发布与商业化能力）。

## 本地运行

```bash
git clone https://github.com/tanyouqing/atoms-copy.git && cd atoms-copy
cp .env.example .env        # 填 DEEPSEEK_API_KEY；没有 Key 可设 LLM_MOCK=1 体验流程
npm ci && npm run dev       # http://localhost:3000
```

Docker：`mkdir -p data && sudo chown 1001:1001 data && docker compose up -d --build`，然后访问 `http://<IP>`。部署细节、内存不足方案、备份见 [docs/10-deployment.md](docs/10-deployment.md)；启用 HTTPS 与浏览器访问排查见 [docs/16-browser-access-https.md](docs/16-browser-access-https.md)。

## 项目结构与文档

- `src/lib/agent/`：流水线、提示词（`prompts/`）、补丁、静态检查；`src/lib/llm/`：DeepSeek 接入、调用封装、mock
- `src/app/api/`：REST 与 SSE 接口；`src/components/workspace/`：工作台；`src/lib/preview/`：沙箱 runtime 与 srcdoc 组装
- `templates/`：8 个模板（`template.html` + 配置契约 + 示例）；`drizzle/`：数据库迁移
- 设计文档：[PRD](docs/01-prd.md)、[架构](docs/04-architecture.md)、[智能体流水线与全部提示词](docs/07-agent-pipeline.md)、[模板](docs/08-templates.md)

## 测试

- CI 门禁：每个 PR 和推送到 `main` 都会在 GitHub Actions 上依次跑 lint、类型检查、单元测试、生产构建和全部 E2E（`LLM_MOCK=1`，无需 Key），任何一步失败即不通过。说明和设为必需检查的方法见 [docs/17-ci.md](docs/17-ci.md)。
- `npm test`：176 个单元测试，覆盖补丁、JSON/HTML 提取、静态检查、srcdoc 行号不变、8 个模板 schema 与渲染、意图修正、限流、SSE 解析、工作台 reducer、数据库查询、8 个模板 × 4 种风格的渲染与静态检查、自定义颜色的对比度修正与回退、风格决策，以及用假 fetch 验证真实模型请求体（`thinking: disabled`、`response_format`）。
- `npm run test:e2e`：23 个 Playwright 用例（`LLM_MOCK=1`，无需 Key），覆盖创建、刷新持久化、改配置、补丁、自动修复、修复失败回退、版本恢复、分享、下载、访客隔离、停止、手机布局，以及风格主题（首页选像素风、一键换风格、文字描述自定义风格、8 个模板 × 3 种风格在 375px 下无横向溢出）。
- `npm run smoke:llm`：用真实 Key 跑 8 条需求 + 2 条追问，输出意图、模板、耗时、静态检查结果。真实模型测试结果：<待补充：冒烟通过条数、平均耗时、平均费用>。`npm run verify:templates`：在真实沙箱里逐个检查模板（`VERIFY_STYLE=pixel|bright|custom` 换风格再查一遍）。

## AI 工具使用

- 方案与文档：Claude（claude.ai）先产出方案，再写成给编码智能体的 14 篇文档（`CLAUDE.md` + `docs/`）。
- 编码：Claude Code 按 `docs/12-tasks.md` 的任务顺序实现，分阶段提交 PR；人工审阅 PR 与模板效果。
- 账单截图：待补充。

## 设计说明 / 已知问题

- **HTTPS 与浏览器入口**：部分评审 / 自动化浏览器不允许打开明文 HTTP 的裸 IP 地址。站点支持用 Let's Encrypt 的 IP 证书（约 6 天有效，定时任务每天检查两次、剩 3 天时续期）启用 HTTPS，原 HTTP 地址保留；国内服务器不使用 sslip.io 域名，因为未备案域名的 80/443 会被云厂商拦截。SSE 流开头发送 2KB 填充注释，避免中间代理攒包导致进度不动。步骤见 docs/16。
- **预览 iframe 增加 `allow-downloads`**：表单和记录管理模板的"导出 CSV"需要；不涉及同源权限，`allow-same-origin` 仍然禁止。
- **仪表盘的存储结构**与其他模板不同：值为 `{ version, base, edited, metrics, charts }`，`base` 是配置数据的哈希，配置被追问修改后以新配置为准（docs/08 §5.2）。
- **结构化输出用 `generateText` + `response_format: json_object` + 自己提取与 zod 校验**，没有用 `generateObject`：模板 schema 里有 refine / default，转换成 JSON Schema 不可靠；自己处理也便于把校验错误喂回模型重试。`deepseekFetch` 对每个请求注入 `thinking: {type: "disabled"}`，非流式请求补 `response_format`，见 `tests/unit/llm-call.test.ts`。
- **生成的应用不出现横向滚动**：看板按预览宽度计算每行列数（每列至少 200px，多行时均分），记录管理表格在窄屏或列多时自动切成卡片视图，表单提交记录同理，仪表盘表格窄屏时单元格换行；`npm run verify:templates` 在 375 / 760 / 1024 / 1280px 下检查页面和内部容器都没有横向滚动。
- **新建应用时模板配置两次不合法**，降级为自由生成（卡片上会说明），而不是直接报错。
- **静态检查在预算用尽后仍失败**时，版本以 `error` 入库并按"放弃"逻辑回退；SSE `done` 返回 `versionId: null`，前端重新拉取项目详情同步当前版本。
- **自动修复轮次中补丁应用失败**不插入系统错误消息（前端会继续下一轮或回退），手动修复失败才提示。
- **停止**：前端断开 SSE，服务端把运行中的卡片标记为"已停止"并写系统消息；前端随后拉取一次项目详情与服务端对齐。
- **UI 组件**：构建环境无法访问 shadcn 组件仓库，`src/components/ui/` 下按 shadcn 的样式手写了 Button、Dialog、Menu、Switch 等少量组件，没有引入 Radix；Toast 用 `sonner`。
- **视觉风格**：首屏和模板区为深色科技风（网格、彩色光晕、粒子连线画布、流动渐变描边、终端元素），内容区明亮中性色 + 橙红点缀；角色头像为内联 SVG 插画，取代原规范的 indigo 主色和字母头像，避开常见 AI 产品的紫色渐变外观；所有动效在"减弱动态效果"下关闭，仍不加载任何外部字体或 CDN 资源。生成出来的应用有自己的风格主题（默认暖纸墨色），和主站分开，见 docs/02 §2、docs/08 §2.3。
- **模板打磨**：8 个模板补齐了成熟小产品常见的能力（搜索 / 排序 / 统计、详情编辑、可撤销删除、快捷键、草稿、批量操作、导出等，见 docs/08 §4 各模板"功能要求"）。配置契约只新增一个可选字段 `form.stepByStep`，旧配置和模型输出不受影响；能力清单（registry `can / cannot`）同步更新，PM 会据此把更多需求留在模板路径。单条删除改为"直接删 + 5 秒撤销"而不是确认弹窗，批量操作仍先确认。模板 JS 行数上限从 600 放宽到 700（最长的 todo 约 660 行），HTML 体积 38–49 KB，仍远低于静态检查的 80 KB 上限，但代码补丁路径的输入 token 会比之前多约 30%。
- **风格主题**（docs/08 §2.3）：用"一套模板 + 多套 CSS 变量主题"而不是三套模板。主题样式在渲染时作为一行普通 `<style>` 注入，借助"非 layer 样式优先于 Tailwind 的 `@layer`"覆盖变量和工具类，模板行号不变。像素字体用 Fusion Pixel（OFL-1.1，`public/vendor/fusion-pixel/`），按 unicode-range 拆成约 30KB 的小文件只下载用到的字，预览和分享时从本站加载（`/vendor/*` 加了 `Access-Control-Allow-Origin: *`，因为沙箱 iframe 的 origin 是 null）；下载的 HTML 引用 jsDelivr 上同一个包，和 Tailwind 脚本一样需要联网。风格选择通过工作台地址 `?style=` 带给首次生成，没有改数据库结构；工作台的风格按钮对模板应用不调用模型、不计入限流，对自由生成的应用则交给工程师按新风格改样式。旧版本（无 `theme.style`）按暖纸墨色渲染，已入库的 HTML 不受影响。
- **代码 Tab 在手机上隐藏**（docs/02 §5.2），手机只保留预览。
- **下载文件名**由 `Content-Disposition` 决定（`<标题>-v<seq>.html`，同时给出 ASCII 回退名）；E2E 中无头 Chromium 的 `suggestedFilename` 取 URL 末段，所以用例直接校验响应头。
- **DeepSeek 的缓存命中 token** 字段（`prompt_cache_hit_tokens`）不在 OpenAI 兼容格式里，`llm_calls.cached_input_tokens` 可能为空，费用估算按未命中计，偏保守。
- **localStorage 垫片**：在 Chromium 中验证（E2E 02）；Safari / Firefox 尚待人工验证。
- IP 直连无 HTTPS，部分浏览器剪贴板 API 不可用，已降级为选中文本并提示"请手动复制"。
- 单文件规模上限约 3 万字符（提示词约束），静态检查上限 8 万字符。
- 进程内的项目锁和用户内存状态只适合单实例部署。
