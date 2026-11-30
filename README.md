# Atoms Demo

[![CI](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml)
[![Live smoke](https://github.com/tanyouqing/atoms-copy/actions/workflows/live-smoke.yml/badge.svg)](https://github.com/tanyouqing/atoms-copy/actions/workflows/live-smoke.yml)
[![Remote browser check](https://github.com/tanyouqing/atoms-copy/actions/workflows/remote-check.yml/badge.svg)](https://github.com/tanyouqing/atoms-copy/actions/workflows/remote-check.yml)

用一句话描述你的应用，一支可见的 AI 团队（产品经理 Mia、工程师 Leo、测试员 Iris）在几十秒内交付一个可交互、可分享的 **React 应用**：源码在服务端的一次性 Docker 容器里构建（只能经 docker-gate 白名单创建），产物在沙箱 iframe 里实时预览；每个版本都可以预览、对比和非破坏式恢复。

| 工作流 | 什么时候跑 | 验证什么 | 是否调用真实模型 |
|---|---|---|---|
| [CI](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml) · `check` | 每个 PR、推送到 main | lint、类型检查、单元测试、生产构建、25 个 E2E（`LLM_MOCK=1`） | 否 |
| [CI](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml) · `sandbox` | 每个 PR、推送到 main | 真实 Docker 上的 55 项隔离证明 + 经 docker-gate 的真实容器构建 | 否 |
| [Live smoke](https://github.com/tanyouqing/atoms-copy/actions/workflows/live-smoke.yml) | 每天一次（北京时间 06:30）、手动 | 在线上站点用真实浏览器生成 2048 和待办清单，各验证六项核心行为 | 是，每次约 4 轮生成，几分钱；不参与 PR 门禁 |
| [Remote browser check](https://github.com/tanyouqing/atoms-copy/actions/workflows/remote-check.yml) | 手动 | 任意地址的首页可达性与截图（可选完整流程） | 可选 |

## 在线体验

- 在线链接：**<https://118.196.109.22/>**（Let's Encrypt IP 证书，浏览器直接打开；`http://` 仍可用）
- 健康检查：<https://118.196.109.22/api/health>（`build.runner.dockerApi` 为 `gate` 表示构建走 docker-gate 沙箱）
- 线上是否可用：看上面的 Live smoke 徽章，最近一次运行的 Summary 有六项核心行为的报告与截图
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
| E1 智能体团队 + 自动修复 | ✅ | 源码检查 + Docker 沙箱构建 + 浏览器运行时检查，最多 4 轮修复，失败回退 |
| E2 版本时间线与回滚 | ✅ | 版本时间线（时间、需求、状态含回退 / 中断）→ 只读预览 → 代码 diff 与改动摘要 → 确认后恢复为新版本（可撤销，刷新仍在），手机可用（[docs/22](docs/22-version-restore.md)） |
| E3 公开分享链接 | ✅ | `/share/<id>`，支持 `?v=<seq>` |
| E4 下载 HTML | ✅ | 构建产物是单文件，双击即可运行 |
| E5 手动"让测试员修复" | ✅ | 预览底部错误条 |
| E6 恢复码 | ✅ | 首页右上角，换设备找回项目 |
| X1 Remix | ❌ | 时间优先给主流程 |
| X2 预览设备切换 | ✅ | 桌面 / 手机宽度 |
| X3 代码可编辑 | ❌ | 只读查看 + 复制；编辑后需要重新走 QA，留作后续 |
| X4 风格主题 | ✅ | 暖纸墨色 / 像素风 / 明亮卡片三套，生成前在首页选，生成后一键切换（不调用模型）；也可以用文字描述别的风格，如"赛博朋克" |

## 实现思路

```
浏览器                                   服务器（Docker Compose，单机）
┌──────────────────────────────┐        ┌────────────────────────────────────────────────┐
│ 首页 / 工作台 / 分享页 (React) │ HTTPS  │ nginx :443 / :80（Let's Encrypt IP 证书）        │
│ 预览 iframe（sandbox，         │ ─────▶ │   └─▶ app :3000  Next.js standalone             │
│   不含 allow-same-origin）     │  SSE   │        ├─ /api/*、智能体流水线 (src/lib/agent)  │
│   └─ 注入的 runtime 脚本       │ ◀───── │        ├─ SQLite (./data/app.db)               │
│      ├ 报错 / ready → 父页面   │        │        └─▶ runner :7070（build 内部网络）      │
│      └ localStorage 垫片       │        │              uid 1000，不挂 Docker socket       │
└──────────────────────────────┘        │              └─▶ docker-gate（dockerapi 内部网络）│
                                        │                   唯一挂 socket，按请求体白名单放行 │
                                        │                   └─▶ 每次构建一个一次性容器       │
                                        │                        esbuild · 无网络 · 只读根    │
                                        │                        非 root · 无 capability     │
                                        │                        512MB / 1 CPU / 64 进程 / 20s │
                                        └──────────────────────┬─────────────────────────┘
                                                               ▼ DeepSeek API（deepseek-flash）
```

一次生成：**Mia**（结构化 JSON：意图、模板、功能点）→ **Leo**（填模板配置 / 自由编写 App.jsx / SEARCH-REPLACE 补丁 → 在 Docker 沙箱里构建）→ **Iris**（构建报错与浏览器运行时报错 → 自动修复 ≤ 4 轮 → 仍失败回退到上一个通过的版本）。

- 生成物是 **React 18 应用**：模型只写 `App.jsx`，与只读的共享组件库 `kit.jsx` 一起由 esbuild 打包；8 个模板本身就是 React 组件，模型只填配置 JSON。
- **服务端构建沙箱**（[docs/19](docs/19-react-build-sandbox.md)）：每次构建新建一个一次性容器（无网络、只读根文件系统、uid 1000、去掉全部 capability、no-new-privileges、默认 seccomp、512MB / 1 CPU / 64 进程、20 秒超时），结果从 stdout 读回，构建完即删除；沙箱信息显示在工程师卡片上，并存进版本的 `build_json`。
- **可验证的隔离与恢复**（[docs/20](docs/20-isolation-and-recovery.md)）：只有 `docker-gate` 挂载 Docker socket，它按请求体白名单只放行"创建符合策略的构建容器"，特权容器、挂载宿主机、exec 等一律 403；`scripts/sandbox-isolation.mjs` 在真实 Docker 上用死循环、联网、写宿主机、fork 炸弹、内存耗尽等恶意代码验证 55 项隔离，CI 的 `sandbox` 任务每个 PR 都跑。沙箱超时 / OOM 自动重试一次、runner 忙时退避、最终失败回退到上一个可用版本并在卡片上说明；服务重启后被打断的生成会标记为中断并可一键重试。
- 编排：Vercel AI SDK（`generateText` / `streamText`）+ 手写 TypeScript 状态机（`src/lib/agent/pipeline.ts`）。每一步都写 `messages` 表并通过 SSE 推给前端，UI 卡片完全由消息驱动，所以刷新后能原样恢复。
- 运行时 QA 发生在浏览器：iframe 里注入的 runtime 上报 `ready` 和报错，`useAutoFix` 决定通过、修复还是放弃；放弃时服务端在同一事务里回退。

## 隔离、恢复与版本

三件事都有自动化证据，不靠口头描述。

**隔离**（[docs/20 §1–4](docs/20-isolation-and-recovery.md)）

- 生成的代码在两层里运行：构建在服务端一次性 Docker 容器里（无网络、只读根文件系统、uid 1000、去掉全部 capability、no-new-privileges、默认 seccomp、512MB / 1 CPU / 64 进程 / 20 秒），运行在浏览器沙箱 iframe 里（永不加 `allow-same-origin`）。
- Docker socket 只挂给 `docker-gate`，它检查请求体，只放行"创建符合策略的构建容器"；特权容器、挂载宿主机、加 capability、exec 一律 403。runner 和 app 都拿不到 socket。
- 证据：[`scripts/sandbox-isolation.mjs`](scripts/sandbox-isolation.mjs) 用死循环、联网、写宿主机、fork 炸弹、内存耗尽、提权等恶意代码跑 55 项检查，CI 的 `sandbox` 任务每个 PR 都跑，报告在该次运行的 Summary 和 `sandbox-isolation-report` 附件里；本地一次完整输出见 [docs/evidence/sandbox-isolation-local.md](docs/evidence/sandbox-isolation-local.md)。gate 策略另有 [`tests/unit/docker-gate.test.ts`](tests/unit/docker-gate.test.ts)，访客之间的数据隔离见 [E2E 10](tests/e2e/10-isolation.spec.ts)。Live smoke 每次还会检查线上 `/api/health` 走的是 gate、每个版本确实在 Docker 沙箱里构建、iframe 不含 `allow-same-origin`。

**异常恢复**（[docs/20 §5](docs/20-isolation-and-recovery.md)）

- 源码报错（带 App.jsx 行号）交给工程师修，最多 4 轮；仍失败就回退到最近一个通过的版本，坏版本留在历史里。
- 沙箱故障（超时、OOM、没有输出）不交给模型修：原样重试一次，仍失败直接回退；runner 忙时退避重试；沙箱不可用时可降级为本机进程构建并在卡片上标出。
- 服务重启后，被打断的生成标为"中断"并给一键重试，不自动续跑（避免重复扣费）。
- 证据：[`tests/unit/recovery.test.ts`](tests/unit/recovery.test.ts)（超时重试、OOM、503 退避、降级、重启清理）、[E2E 05 自动修复](tests/e2e/05-autofix.spec.ts)、[E2E 06 修复失败回退](tests/e2e/06-rollback.spec.ts)、[E2E 11 停止](tests/e2e/11-stop.spec.ts)。

**版本**（[docs/22](docs/22-version-restore.md)）

- 版本时间线显示每个版本的时间、需求原话和状态（通过 / 修复后通过 / 未通过已回退 / 中断）；可以只读预览旧版本、看代码 diff 和改动摘要。
- 恢复是非破坏式的：确认后把旧版本复制成新的当前版本，原来的版本还在，所以恢复本身也能撤销；刷新后结果不变；手机可用。
- 证据：[E2E 07](tests/e2e/07-versions.spec.ts)（时间线 → 预览 → 对比 → 确认恢复 → 刷新 → 撤销）、[E2E 12](tests/e2e/12-mobile.spec.ts)（手机），以及 Live smoke 在线上对两个真实生成的应用各做一次"追问修改 → 恢复首个版本 → 刷新"。

## 关键取舍

**1. 低成本模型下的质量策略（重点）。** 只用 DeepSeek Flash，用四层工程手段兜底，而不是指望模型一次写对：

- **模板优先**：8 个精修模板（待办、记账、表单、看板、落地页、仪表盘、小游戏、记录管理），模型只输出几 KB 的 JSON 配置 → 解决"低成本模型写长代码不稳定"；代价是多样性受限，模板外的需求走自由生成。
- **多步短输出**：PM 与配置都是小 JSON，zod 校验，失败时把校验错误喂回去重试一次 → 格式错误自动恢复。新建时配置两次都不合法，降级为自由生成，保证主流程有结果。
- **自动修复闭环**：源码检查（禁止网络请求、eval、自行挂载）+ 构建报错（esbuild 给出 App.jsx 行号）+ 运行时报错（经 source map 映射回 App.jsx 行号，React 压缩报错换成中文说明），修复提示词带行号片段；最多 4 轮，失败回退 → 用户永远不会停在一个坏版本上。
- **一套模板 × 多套主题**：颜色、字体、圆角、阴影全部是 CSS 变量，每种风格是一组变量值（`src/lib/templates/themes.ts`），配置里只多一个 `theme.style` → 模型只需要选一个词，8 个模板不用维护三份；用户描述的其他风格由 PM 输出一组颜色，服务端做对比度修正后套在模板上。换风格是纯渲染，不花 token。
- **补丁式修改**：SEARCH/REPLACE，精确匹配失败时按行宽松匹配；失败重试一次，再失败才整页重写 → 输出更短更快，不丢已有内容。
- 结论：在成本约束下，用工程手段换稳定性，比依赖模型能力更可控。成本估算：模板路径约 4k 输入 + 1.2k 输出 ≈ **$0.0013/次**，自由生成约 **$0.005/次**（非高峰价）；实际数据用 `npm run usage` 从 `llm_calls` 汇总（待线上跑过真实流量后贴入）。

**2. 服务端构建 vs 浏览器内构建（WebContainer）**：源码在服务端一次性容器里构建，执行隔离可验证、可记录，产物仍是单文件，可以直接 `srcdoc` 渲染和下载；代价是每次构建约 1 秒和一份 runner 服务。App.jsx 规模上限约 3 万字符。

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
| 自然语言 → 可运行应用 + 实时预览 | ✅ | ✅ React 应用，服务端 Docker 沙箱构建，沙箱 iframe 预览 |
| 可见的多智能体团队 | ✅ 团队负责人、产品、架构、工程、数据分析、研究等多个角色 | ✅ 精简为 3 个：Mia 产品经理、Leo 工程师、Iris 测试员（多了"测试员自动修复"这一环） |
| 对话式继续修改 | ✅ | ✅ 改配置 / SEARCH-REPLACE 补丁 / 整页重写三条路径 |
| 版本历史与回滚 | ✅ | ✅ 时间线 + 代码对比 + 非破坏式恢复（恢复本身可撤销） |
| 分享 / 导出 | ✅ 发布上线、导出代码 | ✅ 公开分享链接 + 下载单文件 HTML |
| 风格选择 | 通过对话描述 | ✅ 4 种风格（含文字描述自定义），切换不花 token |
| 免注册即用 | ❌ 需注册登录 | ✅ 匿名访客 + 恢复码 |
| 生成应用自带后端 / 数据库 / 登录 / 支付（Atoms Cloud、Supabase、Stripe） | ✅ | ❌ 数据只在浏览器端持久化 |
| 一键部署、自定义域名、SEO | ✅ | ❌ 只提供分享页 |
| 深度调研智能体、竞速模式（多模型并行择优） | ✅ | ❌ |
| 多文件工程、代码在线编辑 | ✅ | ⚠️ React（App.jsx + 共享组件库），代码只读 |
| 团队协作、计费与订阅 | ✅ | ❌ |

取舍逻辑：评审最先感受到的是"一句话 → 一个能用的东西"，所以把时间全部押在这条主流程的**稳定性**上（模板优先、校验重试、自动修复、失败回退），而不是铺开功能面。后端、部署、调研、竞速这几项每一项都是一个独立子系统，且都会放大低成本模型的不稳定性，放进 6–8 小时只会让主流程变脆。

## 后续规划

1. 多文件 React 工程（多个组件文件）与代码在线编辑：构建沙箱已支持多文件，需要扩展提示词与补丁。
2. 把高质量的自由生成结果沉淀为新模板：数据飞轮。
3. 点选编辑：在预览里点元素直接提修改，补丁定位更准。
4. 竞速模式：同一需求多模型并行，用户择优。
5. 生成应用自带后端与数据库（类 Atoms Cloud）。
6. 迁移到 LangGraph 做可恢复长流程；配置域名（HTTPS 已用 IP 证书启用）。
7. 一键部署到独立子域名、团队协作与计费（对齐 Atoms 的发布与商业化能力）。

## 本地运行

```bash
git clone https://github.com/tanyouqing/atoms-copy.git && cd atoms-copy
cp .env.example .env        # 填 DEEPSEEK_API_KEY；没有 Key 可设 LLM_MOCK=1 体验流程
npm ci && npm run dev       # http://localhost:3000
```

Docker：`mkdir -p data && sudo chown 1001:1001 data && docker compose up -d --build`，然后访问 `http://<IP>`；线上用 `docker-compose.https.yml` 叠加 HTTPS。上线构建沙箱与 docker-gate 的步骤见 [docs/18](docs/18-deploy-react-sandbox.md)、[docs/21](docs/21-deploy-isolation.md)。部署细节、内存不足方案、备份见 [docs/10-deployment.md](docs/10-deployment.md)；启用 HTTPS 与浏览器访问排查见 [docs/16-browser-access-https.md](docs/16-browser-access-https.md)。

## 项目结构与文档

- `src/lib/agent/`：流水线、提示词（`prompts/`）、补丁；`src/lib/build/`：源码检查、构建客户端、外壳、source map；`sandbox/`：构建脚本与 runner（Docker 沙箱）；`src/lib/llm/`：DeepSeek 接入、调用封装、mock
- `src/app/api/`：REST 与 SSE 接口；`src/components/workspace/`：工作台；`src/lib/preview/`：沙箱 runtime 与 srcdoc 组装
- `templates/`：8 个 React 模板（`App.jsx` + 配置契约 + 示例）与共享组件库 `_shared/kit.jsx`；`drizzle/`：数据库迁移
- `sandbox/`：构建镜像、`build.mjs`、`runner.mjs`、`docker-gate.mjs`（策略在 `spec.mjs`）；`scripts/`：隔离证明、线上冒烟、远程浏览器检查等脚本
- 设计文档：[PRD](docs/01-prd.md)、[架构](docs/04-architecture.md)、[智能体流水线与全部提示词](docs/07-agent-pipeline.md)、[模板](docs/08-templates.md)、[React 与构建沙箱](docs/19-react-build-sandbox.md)、[隔离与异常恢复](docs/20-isolation-and-recovery.md)、[版本恢复](docs/22-version-restore.md)、[CI](docs/17-ci.md)

## 测试

- CI 门禁（[docs/17](docs/17-ci.md)）：每个 PR 和推送到 `main` 都跑 `check`（lint、类型检查、单元测试、生产构建、全部 E2E，`LLM_MOCK=1`，无需 Key）和 `sandbox`（真实 Docker 上的隔离证明与经 docker-gate 的容器构建），任何一步失败即不通过。
- `npm test`：275 个单元测试，覆盖补丁、JSX 提取、源码检查、构建（语法错误行号、拒绝非白名单导入、source map 映射回 App.jsx）、docker-gate 策略、异常恢复、版本 diff、srcdoc 行号不变、8 个模板 schema 与构建、意图修正、限流、SSE 解析、工作台 reducer、数据库查询、8 个模板 × 4 种风格的构建，以及用假 fetch 验证真实模型请求体（`thinking: disabled`、`response_format`）。
- `npm run test:e2e`：25 个 Playwright 用例（`LLM_MOCK=1`，无需 Key），覆盖创建、刷新持久化、改配置、补丁、自动修复、修复失败回退、版本恢复完整流程（时间线、预览、代码对比、确认恢复、刷新、撤销，含手机）、分享、下载、访客隔离、停止、手机布局和风格主题。
- 线上冒烟（[`scripts/live-smoke.mjs`](scripts/live-smoke.mjs)，工作流 [Live smoke](.github/workflows/live-smoke.yml)）：从 GitHub 机房用真实 Chromium 打开 <https://118.196.109.22>，从首页输入需求，用真实模型生成 **2048 小游戏**和**待办清单**，每个应用验证六项核心行为：① 生成（三个角色、通过检查、在 Docker 沙箱里构建）② 实时预览（沙箱 iframe 渲染）③ 交互（2048 方向键移动棋盘 / 待办添加任务）④ 刷新持久化（对话、版本、应用数据都在）⑤ 追问修改（得到新版本且预览里能看到改动）⑥ 版本恢复（时间线恢复首个版本 → 新版本、改动消失、刷新不变）。每天定时跑一次并可手动触发，不在 PR 上跑；也不在推送 main 后自动跑，因为线上是手动部署的，部署后手动触发一次即可。本地：`node scripts/live-smoke.mjs --url https://118.196.109.22`。
- `npm run smoke:llm`：用真实 Key 跑 8 条需求 + 2 条追问，输出意图、模板、耗时、是否 React、构建沙箱类型。真实模型测试结果：<待补充：冒烟通过条数、平均耗时、平均费用>。`npm run verify:templates`：在真实沙箱里逐个检查模板（`VERIFY_STYLE=pixel|bright|custom` 换风格再查一遍）。

## AI 工具使用

- 方案与文档：Claude（claude.ai）先产出方案，再写成给编码智能体的 14 篇文档（`CLAUDE.md` + `docs/`）。
- 编码：Claude Code 按 `docs/12-tasks.md` 的任务顺序实现，分阶段提交 PR；人工审阅 PR 与模板效果。
- 账单截图：待补充。

## 设计说明 / 已知问题

- **生成物改为 React + 服务端构建沙箱**（docs/19）：React 18.3.1 用 UMD（预览时从本站 `public/vendor/` 加载，下载的 HTML 引用 jsDelivr），esbuild 把 `react` 映射到 `window.React`，所以构建容器不需要 npm 安装、不需要联网。8 个模板从原生 JS 改写为 React，保留原有 DOM id 与交互，配置契约不变。
- **Docker socket 只给 docker-gate**（docs/20 §2）：没有用现成的 socket 代理（按接口类别放行挡不住"创建特权容器"），也没有改用 rootless Docker（要改宿主机安装，单机手工运维风险大）；gate 是约 150 行的请求体白名单，只在内部网络对 runner 开放。gate 自身仍以 root 持有 socket，rootless / gVisor 留作下一步。runner 改为 uid 1000、不挂 socket；app 与 gate 不在同一网络。
- **沙箱故障不交给模型修**：构建超时、OOM、容器没有输出属于基础设施问题，原样重试一次，仍失败就直接回退到上一个可用版本，不消耗 4 轮修复预算（docs/20 §5）。
- **服务重启不续跑被打断的生成**：中间状态只在内存里，续跑要重放模型调用、可能重复扣费；改为启动时和打开项目时把遗留的"进行中"卡片标为中断，并给一条可重试的提示。
- **沙箱不可用时降级**：`BUILD_FALLBACK=local`（默认）时 runner 不通就在应用容器内用子进程跑同一个 `build.mjs`，卡片标"本机进程（沙箱不可用）"，保证主流程可用；`/api/health` 的 `build.runner.ok` 可确认沙箱在工作。设为 `off` 则直接报错。
- **旧版本（单文件 HTML）**：仍可预览、回滚、分享；对它提修改时按原功能改写为 React，运行时自动修复不再支持（提示重新生成）。
- **自由生成也使用 kit.jsx**：模型写的 App.jsx 与模板共享组件库和主题样式类，因此换风格对所有 React 应用都不调用模型。
- **HTTPS 与浏览器入口**：部分评审 / 自动化浏览器不允许打开明文 HTTP 的裸 IP 地址。站点支持用 Let's Encrypt 的 IP 证书（约 6 天有效，定时任务每天检查两次、剩 3 天时续期）启用 HTTPS，原 HTTP 地址保留；国内服务器不使用 sslip.io 域名，因为未备案域名的 80/443 会被云厂商拦截。SSE 流开头发送 2KB 填充注释，避免中间代理攒包导致进度不动。步骤见 docs/16。
- **预览 iframe 增加 `allow-downloads`**：表单和记录管理模板的"导出 CSV"需要；不涉及同源权限，`allow-same-origin` 仍然禁止。
- **仪表盘的存储结构**与其他模板不同：值为 `{ version, base, edited, metrics, charts }`，`base` 是配置数据的哈希，配置被追问修改后以新配置为准（docs/08 §5.2）。
- **结构化输出用 `generateText` + `response_format: json_object` + 自己提取与 zod 校验**，没有用 `generateObject`：模板 schema 里有 refine / default，转换成 JSON Schema 不可靠；自己处理也便于把校验错误喂回模型重试。`deepseekFetch` 对每个请求注入 `thinking: {type: "disabled"}`，非流式请求补 `response_format`，见 `tests/unit/llm-call.test.ts`。
- **生成的应用不出现横向滚动**：看板按预览宽度计算每行列数（每列至少 200px，多行时均分），记录管理表格在窄屏或列多时自动切成卡片视图，表单提交记录同理，仪表盘表格窄屏时单元格换行；`npm run verify:templates` 在 375 / 760 / 1024 / 1280px 下检查页面和内部容器都没有横向滚动。
- **新建应用时模板配置两次不合法**，降级为自由生成（卡片上会说明），而不是直接报错。
- **恢复 = 新建版本**（docs/22）：用户恢复旧版本时不移动指针，而是复制成新的当前版本（`source=restore`），原当前版本保留，所以恢复可以再恢复回去；产物原样复用、不重新构建（旧版本已通过检查）。未通过检查的版本只能预览和对比，不能恢复。代码对比用自带的行级 LCS diff（`src/lib/diff.ts`，不加依赖）。
- **构建在预算用尽后仍失败**时，版本以 `error` 入库并按"放弃"逻辑回退；SSE `done` 返回 `versionId: null`，前端重新拉取项目详情同步当前版本。
- **预览就绪信号不只等 `load`**（docs/09 §4.3）：生成的应用偶尔引用外部图片或字体，国内访问时这些请求可能挂几十秒，页面早已渲染可用但 `load` 不来，测试员会误判"页面加载超时"并让工程师白修一轮。现在 DOM 解析完 1500ms 后页面不空即上报就绪，空白页才等 `load`（最晚 8 秒），死循环仍由 25 秒超时兜底。
- **自动修复轮次中补丁应用失败**不插入系统错误消息（前端会继续下一轮或回退），手动修复失败才提示。
- **停止**：前端断开 SSE，服务端把运行中的卡片标记为"已停止"并写系统消息；前端随后拉取一次项目详情与服务端对齐。
- **UI 组件**：构建环境无法访问 shadcn 组件仓库，`src/components/ui/` 下按 shadcn 的样式手写了 Button、Dialog、Menu、Switch 等少量组件，没有引入 Radix；Toast 用 `sonner`。
- **视觉风格**：首屏和模板区为深色科技风（网格、彩色光晕、粒子连线画布、流动渐变描边、终端元素），内容区明亮中性色 + 橙红点缀；角色头像为内联 SVG 插画，取代原规范的 indigo 主色和字母头像，避开常见 AI 产品的紫色渐变外观；所有动效在"减弱动态效果"下关闭，仍不加载任何外部字体或 CDN 资源。生成出来的应用有自己的风格主题（默认暖纸墨色），和主站分开，见 docs/02 §2、docs/08 §2.3。
- **模板打磨**：8 个模板补齐了成熟小产品常见的能力（搜索 / 排序 / 统计、详情编辑、可撤销删除、快捷键、草稿、批量操作、导出等，见 docs/08 §4 各模板"功能要求"）。配置契约只新增一个可选字段 `form.stepByStep`，旧配置和模型输出不受影响；能力清单（registry `can / cannot`）同步更新，PM 会据此把更多需求留在模板路径。单条删除改为"直接删 + 5 秒撤销"而不是确认弹窗，批量操作仍先确认。（这些能力已随模板一起改写为 React，见 templates/*/App.jsx。）
- **风格主题**（docs/08 §2.3）：用"一套模板 + 多套 CSS 变量主题"而不是三套模板。主题样式在渲染时作为一行普通 `<style>` 注入，借助"非 layer 样式优先于 Tailwind 的 `@layer`"覆盖变量和工具类，模板行号不变。像素字体用 Fusion Pixel（OFL-1.1，`public/vendor/fusion-pixel/`），按 unicode-range 拆成约 30KB 的小文件只下载用到的字，预览和分享时从本站加载（`/vendor/*` 加了 `Access-Control-Allow-Origin: *`，因为沙箱 iframe 的 origin 是 null）；下载的 HTML 引用 jsDelivr 上同一个包，和 Tailwind 脚本一样需要联网。风格选择通过工作台地址 `?style=` 带给首次生成，没有改数据库结构；工作台的风格按钮对模板应用不调用模型、不计入限流，自由生成的 React 应用同样只换外壳主题（它们也用 kit 与主题样式类）。旧版本（无 `theme.style`）按暖纸墨色渲染，已入库的 HTML 不受影响。
- **代码 Tab 在手机上隐藏**（docs/02 §5.2），手机只保留预览。
- **下载文件名**由 `Content-Disposition` 决定（`<标题>-v<seq>.html`，同时给出 ASCII 回退名）；E2E 中无头 Chromium 的 `suggestedFilename` 取 URL 末段，所以用例直接校验响应头。
- **DeepSeek 的缓存命中 token** 字段（`prompt_cache_hit_tokens`）不在 OpenAI 兼容格式里，`llm_calls.cached_input_tokens` 可能为空，费用估算按未命中计，偏保守。
- **localStorage 垫片**：在 Chromium 中验证（E2E 02）；Safari / Firefox 尚待人工验证。
- 通过 `http://` 访问时部分浏览器剪贴板 API 不可用，已降级为选中文本并提示"请手动复制"；用 `https://` 访问没有这个问题。
- **线上冒烟用真实模型**：生成结果每次不同，脚本只断言与具体实现无关的行为（2048 按方向键后棋盘数字变化、待办能添加并在刷新后保留、追问要求的固定文字出现在预览里），并按 API 返回的版本号推进，自动修复多出的版本不影响判断。
- App.jsx 规模上限约 3 万字符（提示词约束），源码检查上限 6 万字符。
- 进程内的项目锁和用户内存状态只适合单实例部署。
