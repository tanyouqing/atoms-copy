# Atoms Demo · 项目说明（第二版）

> 一句话描述应用 → 一支看得见的 AI 团队（Mia 产品经理、Leo 工程师、Iris 测试员）交付一个 **React 应用** → 源码在**服务端一次性 Docker 容器**里构建 → 在沙箱 iframe 里实时预览 → 可继续对话修改、对比版本、非破坏式恢复、公开分享。免注册，数据存 SQLite。
>
> - 在线体验：**<https://118.196.109.22/>**（Let's Encrypt IP 证书，浏览器直接打开）
> - 健康检查：<https://118.196.109.22/api/health>
> - 代码：<https://github.com/tanyouqing/atoms-copy>
> - 线上每日自检：[Live smoke](https://github.com/tanyouqing/atoms-copy/actions/workflows/live-smoke.yml) · 合并门禁：[CI](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml)

本文所有数字都来自仓库里的测试、CI 运行记录和报告，每一条都附了链接，可以直接点开核对。

---

## 0. 一页看懂：第一轮评审之后改了什么

第一轮评审指出了三个问题，另外一份评审意见让我们看到了还需要补的三块。下表是逐条的对应关系。

| 评审指出的问题 | 根因 | 我们做了什么 | 现在可以怎么验证 |
|---|---|---|---|
| 浏览器入口受限，只能用接口调通 | 站点只有 `http://` 裸 IP，评审的浏览器工具拒绝打开明文地址（nginx 日志里评审 IP 只有 curl 和 Python 请求，没有加载过任何 JS） | 上线 Let's Encrypt **IP 证书**（HTTPS，自动续期），并修了两个会让"入口看起来坏了"的问题 | 浏览器打开 <https://118.196.109.22/>；Live smoke 从 GitHub 机房用真实 Chromium 每天跑一次 |
| 生成物不是 React | 早期为了稳定，生成物是原生 JS 单文件 HTML | 生成物改为 **React 18**：模型只写 `App.jsx`，8 个模板全部改写成 React 组件 | 工程师卡片显示构建信息；下载的 HTML 里是 React 打包产物 |
| 只在浏览器 iframe 里执行，没有服务端沙箱 | 原架构没有服务端执行环节 | **每次构建一个一次性 Docker 容器**（无网络、只读、非 root、无 capability、资源上限），再加一层 **docker-gate** 策略闸门 | `/api/health` 中 `build.runner.dockerApi` 为 `gate`；CI 每个 PR 跑 **55 项隔离证明** |
| 版本恢复没有形成完整流程 | 只有"回滚指针"，没有预览、对比、确认 | 版本时间线 → 只读预览 → 代码 diff → 确认恢复（生成新版本，可撤销）→ 刷新仍在，手机可用 | E2E 07、12；Live smoke 第 6 项 |
| 隔离边界、异常恢复缺少验证 | 只有描述，没有证据 | 威胁模型 + 恶意代码探针 + 故障注入单测，全部进 CI | [隔离报告](evidence/sandbox-isolation-local.md)、`recovery.test.ts` |
| CI 门禁不充分 | 没有合并门禁 | `check`（lint、类型、单元、构建、E2E）+ `sandbox`（真实 Docker）两道门禁，外加线上每日冒烟 | [CI 运行记录](https://github.com/tanyouqing/atoms-copy/actions/workflows/ci.yml) |

**最新一次证据（2026-11-30）：**

- CI [#46420805708](https://github.com/tanyouqing/atoms-copy/actions/runs/46420805708)（main）：单元测试 **275 通过 / 2 跳过**（跳过的 2 个是真实容器用例，由 `sandbox` 任务执行），E2E **25/25**，隔离证明 **55/55**，经 gate 的真实容器构建 **14/14**。
- Live smoke [#46420860257](https://github.com/tanyouqing/atoms-copy/actions/runs/46420860257)（线上站点 + 真实 DeepSeek）：**13/13 通过**，2048 与待办清单各六项核心行为全部通过。

---

## 1. 三分钟验证

| # | 做什么 | 应该看到 |
|---|---|---|
| 1 | 浏览器打开 <https://118.196.109.22/api/health> | `"mock":false`，`"model":"deepseek-flash"`，`build.mode` 为 `docker`，`build.runner.dockerApi` 为 `gate`，并列出容器限制（512MB / 1 CPU / 64 进程 / 20 秒） |
| 2 | 打开 <https://118.196.109.22/>，输入"做一个 2048 小游戏"（或点一个示例） | 左侧三张角色卡片依次工作；工程师卡片写明"Docker 隔离容器"构建；右侧出现可玩的游戏 |
| 3 | 在预览里玩几步，然后刷新页面 | 对话、卡片、版本和游戏数据都还在 |
| 4 | 继续说"标题改成我的 2048" | 生成 v2，预览中能看到改动 |
| 5 | 打开"版本"分页，点 v1 的"预览"→"查看改动"→"恢复此版本"并确认 | 生成新的 v3（来自 v1），v2 仍在历史里；刷新后仍是 v3；还可以再恢复回 v2 |
| 6 | 点"分享"开启公开链接，用无痕窗口打开 | 无需登录即可使用；关闭分享后链接 404 |

不想手动点：看 [Live smoke 最近一次运行](https://github.com/tanyouqing/atoms-copy/actions/runs/46420860257) 的 Summary，里面是同样六步的报告和截图。

---

## 2. 架构

```mermaid
flowchart LR
  subgraph Browser["浏览器"]
    UI["首页 / 工作台 / 分享页<br/>Next.js + React"]
    IF["预览 iframe<br/>sandbox=allow-scripts<br/>（永不加 allow-same-origin）"]
    UI -- "srcdoc + 随机 channel" --> IF
    IF -- "ready / 报错 / 存储垫片<br/>postMessage" --> UI
  end

  subgraph Server["服务器（Docker Compose，单机）"]
    NG["nginx :443/:80<br/>IP 证书，按请求解析 upstream"]
    APP["app :3000<br/>Next.js · 智能体流水线 · SSE"]
    DB[("SQLite<br/>项目 / 消息 / 版本 / 调用记录")]
    RUN["runner :7070<br/>uid 1000 · 无 socket · 只读"]
    GATE["docker-gate :2375<br/>唯一挂 docker.sock<br/>请求体白名单"]
    BOX["一次性构建容器<br/>esbuild · 无网络 · 只读根<br/>无 capability · 512MB/1CPU/64 进程/20s"]
  end

  LLM["DeepSeek API<br/>deepseek-flash"]

  UI -- HTTPS / SSE --> NG --> APP
  APP --> DB
  APP -- "build 内部网络" --> RUN
  RUN -- "dockerapi 内部网络" --> GATE
  GATE -- "只放行合规的创建 / 启动 / 删除" --> BOX
  BOX -- "stdout：单文件 HTML 或带行号的报错" --> RUN
  APP -- "thinking: disabled" --> LLM
```

**一次生成的流程**

1. **Mia（产品经理）**：输出小 JSON（意图、模板、功能点），zod 校验，意图按规则修正（没有版本时强制"新建"等）。
2. **Leo（工程师）**：三条路径之一。模板应用只填配置 JSON；模板外需求自由编写 `App.jsx`（流式显示）；追问修改用 SEARCH/REPLACE 补丁。然后送进 Docker 沙箱构建。
3. **Iris（测试员）**：源码检查（禁止网络请求、eval、非白名单导入）→ 构建报错（esbuild 给出 App.jsx 行号）→ 浏览器运行时报错（经 source map 映射回 App.jsx 行号）。发现问题就交回 Leo 修，最多 4 轮；仍失败则回退到上一个通过的版本。

每一步都写进 `messages` 表并经 SSE 推给前端。UI 卡片完全由消息驱动，所以刷新、换设备（恢复码）后能原样恢复。

---

## 3. 核心改动：每一项的工程过程

每一节都按同一个顺序写：**问题 → 诊断 → 考虑过的方案 → 决定与代价 → 验证证据 → 剩下的限制**。

### 3.1 浏览器入口：HTTPS（PR [#14](https://github.com/tanyouqing/atoms-copy/pull/14)、[#15](https://github.com/tanyouqing/atoms-copy/pull/15)、[#20](https://github.com/tanyouqing/atoms-copy/pull/20)）

**问题**：评审反馈"接口可生成 2048，但浏览器入口受限"。

**诊断**：没有猜，先看日志。写了 `scripts/server/nginx-visits.sh` 按 IP 汇总访问。评审时段（2026-11-29 06:34–06:42 UTC）的来访 IP 只有 `curl` 和 `Python-urllib` 的请求，建项目、生成、查询全部 200，但**没有任何一次加载 `/_next/static/*.js`**。结论是评审的浏览器工具根本没连上站点，只用脚本调通了接口。我们又用无头 Chromium 在非安全上下文（`isSecureContext === false`）下跑完了 7 步主流程，0 报错，排除了"代码在 HTTP 下坏掉"的可能。最可能的原因是浏览器的 HTTPS-Only 策略拒绝打开明文裸 IP。

**方案对比**

| 方案 | 结论 |
|---|---|
| sslip.io 之类的通配域名 + 证书 | 不用：国内服务器上，未备案域名的 80/443 会被云厂商拦截 |
| 购买域名并备案 | 不用：备案周期远超 48 小时 |
| 自签证书 | 不用：浏览器照样拦 |
| **Let's Encrypt IP 证书** | 采用：浏览器信任，不需要域名；代价是证书只有约 6 天有效期，需要可靠的自动续期 |

**决定**：上线 IP 证书，定时任务每天检查两次、剩 3 天时续期；`http://` 保留，已发出的链接不失效。顺带修了三个"会让入口看起来坏了"的问题：

- SSE 开头发 2KB 填充，避免中间代理攒包，导致进度一直不动；
- 浏览器禁用 Cookie 时顶部给出明确提示（否则新建项目后 404）；
- nginx 只在启动时解析 `app` 的地址，app 容器重建换了 IP 后会一直 502。改为经 Docker DNS 按请求解析（PR #20）。这是上线 #19 时真实遇到的故障。

**验证**：一键体检脚本 `scripts/server/diagnose.sh`；Live smoke 每次从 GitHub 机房（海外）用真实浏览器打开站点，并断言 `secureContext=true`。

**限制**：没有域名，证书 6 天一续，续期依赖服务器上的 cron。排查与上线步骤见 [docs/16](16-browser-access-https.md)。

### 3.2 生成物改为 React + 服务端构建沙箱（PR [#17](https://github.com/tanyouqing/atoms-copy/pull/17)、[#18](https://github.com/tanyouqing/atoms-copy/pull/18)）

**问题**：生成物是原生 JS，而且只在浏览器 iframe 里执行，没有服务端执行环节。

**方案对比**

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| 浏览器内构建（WebContainer / Babel standalone） | 不占服务器 | 仍然"只在浏览器里执行"，没解决评审的问题；隔离不可验证 | 不用 |
| 常驻构建服务（一个长期运行的 Node 进程） | 快 | 不可信源码和服务共享进程，一次越狱影响所有人 | 不用 |
| **每次构建一个一次性 Docker 容器** | 每次干净环境，限制可被测量和证明，构建完即删 | 每次约多一次容器启动；多一个 runner 服务 | **采用** |

**关键设计**

- 模型只写 `App.jsx`，只能导入 `react` 和只读的共享组件库 `kit.jsx`。esbuild 把 `react` 映射到 `window.React`（UMD），所以**容器里不需要 npm 安装、不需要联网**，这正是"无网络"限制能成立的前提。
- 模板优先的策略不变：8 个模板改写为 React 组件，模型仍然只填配置 JSON，低成本模型的稳定性不受影响。
- 构建报错带 App.jsx 行号，运行时报错经 source map 映射回 App.jsx 行号，React 压缩过的报错换成中文说明。修复提示词依赖这些行号。
- 产物仍是单文件 HTML，可以直接 `srcdoc` 预览、下载后双击运行。

**验证**：`tests/unit/build.test.ts`（语法错误行号、拒绝非白名单导入、source map 映射）；`themes.test.ts` 构建 8 个模板 × 4 种风格；Live smoke 断言每个版本都在 Docker 沙箱里构建（线上实测单次构建 18–40ms）。

**限制**：生成应用的**运行**仍在浏览器 iframe 里，服务端沙箱负责的是**构建**这一步。规格见 [docs/19](19-react-build-sandbox.md)。

### 3.3 可证明的隔离：docker-gate（PR [#19](https://github.com/tanyouqing/atoms-copy/pull/19)）

**问题**：第一版里 runner 挂着 Docker socket。谁能访问 socket，谁就等于拿到宿主机 root，所以"容器隔离"只是表面上的。

**方案对比**

| 方案 | 为什么没选 / 为什么选 |
|---|---|
| 现成的 docker-socket-proxy | 按接口类别放行（如 `CONTAINERS=1 POST=1`），但"能创建容器"本身就能提权：`{"HostConfig":{"Privileged":true,"Binds":["/:/host"]}}`。**必须看请求体**，它做不到 |
| rootless Docker | 要改宿主机的 Docker 安装、cgroup 委派和存储驱动，对一台手工运维的单机风险大，出问题难回滚 |
| gVisor（runsc） | 同样要改宿主机；留作下一步 |
| **自写 docker-gate（约 150 行，只用 Node 内置模块）** | 不改宿主机，随时可回滚；按**请求体白名单**放行，可以单元测试 |

**gate 的策略**：只放行"创建一个符合规格的构建容器"及对它的启动、等待、读日志、删除。创建请求只允许列出的字段，镜像和命令固定为 `node /opt/sandbox/build.mjs`，用户固定 `1000:1000`，网络固定 `none`，必须只读、`CapDrop: ALL`、`no-new-privileges`，资源上限有硬顶。特权、挂载、加 capability、换镜像、exec、拉镜像、读宿主信息，一律 403。runner 改为 uid 1000 且不挂 socket；app 和 gate 不在同一个网络里，连 gate 的域名都解析不到。

**验证**（[完整报告](evidence/sandbox-isolation-local.md)，CI `sandbox` 任务每个 PR 都跑）：`scripts/sandbox-isolation.mjs` 在真实 Docker 上跑 **55 项检查**：

| 组 | 数量 | 内容（节选，括号里是实测结果） |
|---|---|---|
| A 恶意代码探针 | 20 | 非 root（uid=1000）；capability 全为 0；setuid(0) → EPERM；只有回环网卡；DNS / HTTP / TCP 外联失败，包括云元数据 169.254.169.254；写 `/etc/passwd` → EROFS；`/tmp` 限 16MB 且不可执行；fork 炸弹在约 57 个进程处被挡；内存耗尽被 OOM 杀掉（137）；死循环 20 秒后被强制停止；探针容器事后全部删除 |
| B gate 策略 | 31 | 28 类越权请求全部 403（特权、挂载 `/`、挂载 socket、host 网络、加 SYS_ADMIN、关 seccomp、换镜像、`sh -c`、root 用户、exec、带版本前缀的 exec、拉镜像等）；合法规格放行；列容器只能看到构建容器 |
| C 完整链路 | 4 | app → runner → gate → 容器构建成功；语法错误带行号返回且不算沙箱故障；结束后 0 个残留容器 |

另外 `tests/unit/docker-gate.test.ts` 有 **72 个**策略单测。

**限制**：gate 自己仍以 root 持有宿主机 socket，它是唯一的高权限组件。攻击面已缩小到"一个 150 行、只在内部网络监听、只认 runner 的 HTTP 服务"，但没有消除。下一步是 rootless Docker 或 gVisor。CPU 上限只做了配置检查，没有压测探针；死循环由墙钟超时兜底。详见 [docs/20 §7](20-isolation-and-recovery.md)。

### 3.4 异常恢复（PR [#19](https://github.com/tanyouqing/atoms-copy/pull/19)）

**设计原则**：先分清"源码错了"还是"基础设施出了问题"，两类处理完全不同。把沙箱超时交给模型修，只会白白浪费修复预算和 token。

- **源码问题**交给模型修，4 轮预算；用尽后回退到上一个通过的版本，坏版本留在历史里。用户永远不会停在一个坏版本上。
- **基础设施问题**（超时、OOM、容器没有输出）原样重试一次，仍失败直接回退，不消耗修复预算。
- **服务重启**不自动续跑被打断的生成：中间状态只在内存里，续跑要重放模型调用，可能重复扣费、重复建版本。改为标记"中断"，并给一键重试。

完整的故障模式表见第 5 节。

### 3.5 版本恢复的完整用户流程（PR [#21](https://github.com/tanyouqing/atoms-copy/pull/21)）

**问题**：原来的"回滚"只是移动当前版本指针。用户看不到旧版本是什么样、改了什么，回滚后也撤销不了。

**决定**：**恢复 = 新建版本**。确认后把旧版本复制成新的当前版本（`source=restore`，记录 `restored_from_id`），原来的版本全部保留，所以恢复本身也能再恢复回去。产物原样复用、不重新构建，因为旧版本已经通过检查。未通过检查的版本只能预览和对比，不能恢复。

**流程**：时间线（版本号、时间、来源、状态、需求原话）→ 只读预览（黄色提示条"正在查看 v1，当前仍是 v2"）→ 改动（"本版改动"与"与当前对比"两种视角，摘要 + 带行号的 unified diff）→ 确认弹窗 → toast"已恢复到 v1，生成新版本 v3"。手机上有独立的"版本"分段，全程无横向滚动。

**取舍**：diff 用自写的行级 LCS（`src/lib/diff.ts`，超过 400 万格时退化为整段替换），没有引入依赖。

**验证**：E2E 07（完整流程 + 撤销 + 接口拒绝恢复当前版本和未通过的版本）、E2E 12（手机）、`diff.test.ts`、`queries.test.ts`；Live smoke 在线上对两个真实生成的应用各做一次"追问修改 → 恢复 v1 → 刷新"。规格见 [docs/22](22-version-restore.md)。

### 3.6 CI 门禁与线上冒烟（PR [#16](https://github.com/tanyouqing/atoms-copy/pull/16)、[#22](https://github.com/tanyouqing/atoms-copy/pull/22)–[#24](https://github.com/tanyouqing/atoms-copy/pull/24)）

| 工作流 | 什么时候跑 | 验证什么 | 用真实模型吗 |
|---|---|---|---|
| CI · `check` | 每个 PR、推送到 main | lint、类型检查、275 个单元测试、生产构建、25 个 E2E（`LLM_MOCK=1`） | 否 |
| CI · `sandbox` | 每个 PR、推送到 main | 真实 Docker 上的 55 项隔离证明 + 经 gate 的 14 个真实容器构建用例 | 否 |
| Live smoke | 每天北京时间 06:30、手动 | 线上站点 + 真实浏览器 + 真实模型，2048 与待办清单各六项核心行为 | 是（每次几分钱） |

**为什么 PR 门禁不调真实模型**：结果不确定、要花钱、要密钥。门禁必须确定、免费、对 fork 安全。真实模型只在每日冒烟里跑，而且冒烟只断言与具体实现无关的行为（2048 按方向键后棋盘变化、待办刷新后仍在、追问要求的文字出现在预览里）。

**为什么冒烟不在推送 main 后自动跑**：线上是手动部署的，推送不等于已部署，那样测到的会是旧版本。

**冒烟发现了一个真实的用户 bug**（PR #23）：第一次线上冒烟在 2048 步骤失败。排查发现 GitHub 机房加载首页 JS 超过 5 秒，脚本在 React hydration 之前就填好了输入框，hydration 用空状态覆盖了文本，提交按钮一直是禁用状态。这不只是测试脚本的问题：**网速慢的真实用户也会丢失在页面加载完之前输入的文字**。修复方法是挂载时把 DOM 里的值同步进状态（首页输入框和工作台输入框），并把 JS 人为延迟 8 秒做对照：修复前文本丢失、按钮禁用，修复后文本保留、按钮可用。

**修复后的线上结果**（[运行 #46420860257](https://github.com/tanyouqing/atoms-copy/actions/runs/46420860257)）：

| 步骤 | 2048 | 待办清单 |
|---|---|---|
| 0 首页与健康检查 | 2.5s，模型 deepseek-flash，构建走 docker + gate，`secureContext=true` | 同左 |
| 1 生成 | 14.6s，模板 game，Docker 构建 40ms | 13.4s，模板 todo，Docker 构建 18ms |
| 2 实时预览 | 棋盘渲染；iframe 不含 `allow-same-origin` | 有输入框；同左 |
| 3 交互 | 方向键后棋盘变化 | 添加任务成功 |
| 4 刷新持久化 | 4 张卡片与棋盘都还在 | 任务还在 |
| 5 追问修改 | v2（改配置），预览出现指定文字 | 同左 |
| 6 版本恢复 | v3 来自 v1，v2 仍在历史里，刷新后不变 | 同左 |

---

## 4. 安全与隔离：威胁模型

**不可信的输入**：用户需求和模型输出（JSON、App.jsx）。**要保护的资产**：宿主机、DeepSeek Key、其他访客的数据、用户浏览器里主站的 Cookie 和存储。

| 威胁 | 入口 | 防线（由外到内） | 证据 |
|---|---|---|---|
| 生成的代码在构建时逃逸到宿主机 | App.jsx 进入构建器 | 源码检查 → 一次性容器（无网络、只读、uid 1000、无 capability、no-new-privileges、默认 seccomp、资源上限）→ 容器内看不到 socket | 隔离证明 A 组 20 项 |
| 被攻破的 runner 借 Docker API 提权 | runner → Docker | runner 没有 socket；gate 按请求体白名单只放行合规构建容器 | B 组 31 项、`docker-gate.test.ts` 72 项 |
| app 被攻破后直接操作 Docker | app → gate | app 不在 `dockerapi` 网络，解析不到 gate | 部署文档 [docs/21](21-deploy-isolation.md) 的验证步骤 |
| 生成的应用在浏览器里读主站 Cookie / 存储 | 预览 iframe | `sandbox="allow-scripts"`，**永不加 `allow-same-origin`**（opaque origin）；父页面只接受本次渲染随机 channel 的消息；应用数据经垫片 postMessage 回父页面 | Live smoke 每次断言；E2E 02 |
| 生成的应用外联、泄露数据 | 预览运行时 | 源码检查禁止 fetch / XHR / WebSocket 等；外部脚本只允许白名单（Tailwind、React UMD、Chart.js） | `build.test.ts`、源码检查单测 |
| 访客越权访问他人项目 | REST 接口 | 所有项目 / 版本接口校验访客归属，不属于则 404 | E2E 10 |
| 刷接口消耗模型额度 | 生成接口 | 访客、IP、全站三级滚动 24 小时限流 | `rate-limit.test.ts` |
| Key 泄露 | 日志、前端 | Key 只在服务端环境变量；日志不打印 Key 和提示词全文 | 代码规范 + 评审 |

---

## 5. 故障模式表

| 故障 | 系统怎么处理 | 用户看到什么 | 测试 |
|---|---|---|---|
| 模型 JSON 不合法 | 把 zod 校验错误喂回模型重试一次；新建时配置两次都不合法则降级为自由生成 | 卡片说明已降级 | `extract.test.ts`、`intent.test.ts` |
| 构建失败（源码错） | 带 App.jsx 行号交给工程师打补丁，与运行时修复共享 4 轮预算 | 测试员卡片"第 n/4 轮" | E2E 05 |
| 运行时报错 | 经 source map 映射回 App.jsx 行号后修复 | 同上 | E2E 05、`build-srcdoc.test.ts` |
| 4 轮后仍失败 | 版本记为 error 保留，当前版本回退到最近通过的版本；没有则提示重新生成 | "修复失败，已回退到 vN" | E2E 06、`recovery.test.ts` |
| 构建超时 / OOM / 容器无输出 | 标记为基础设施故障，原样重试一次；仍失败直接回退，不交给模型修 | "构建沙箱异常（已自动重试一次），已回退到 vN" | `recovery.test.ts` |
| runner 忙（503） | 退避 1s / 2s / 4s | 构建卡片"排队 n 次" | `recovery.test.ts` |
| runner / gate 不可用 | 默认降级为 app 容器内子进程构建（同一个 build.mjs），可配置为直接报错 | "本机进程（沙箱不可用）"，不会被伪装成沙箱构建 | `recovery.test.ts` |
| runner 重启 | 启动时清理遗留的构建容器 | 无 | 隔离证明 C 组"0 残留" |
| app 重启 / 崩溃 | 启动时和打开项目时，把遗留的"进行中"卡片标为中断 | "服务重启，上一轮生成被中断…" + 重试按钮 | `recovery.test.ts` + 手动验证 |
| app 容器重建换了 IP | nginx 按请求解析 upstream | 无感知 | PR #20 本地重建验证 |
| 用户点停止 / 断网 | 中止模型调用与构建 | "已停止"，输入框恢复 | E2E 11 |
| 页面加载完之前就输入 | 挂载时同步 DOM 值 | 文字不丢 | PR #23 延迟 JS 对照验证 + Live smoke |
| 模型超时 / 限流 / 断网 | 统一错误码与中文提示 | "重试"按钮 | `sse-client.test.ts`、E2E |

---

## 6. 测试金字塔

```
                 ┌───────────────────────────┐
                 │ Live smoke  13 项 / 天     │  线上 + 真实浏览器 + 真实模型
               ┌─┴───────────────────────────┴─┐
               │ E2E  25 个（Playwright，mock） │  完整用户流程，每个 PR
             ┌─┴───────────────────────────────┴─┐
             │ 沙箱  55 项隔离证明 + 14 个真实构建 │  真实 Docker，每个 PR
           ┌─┴───────────────────────────────────┴─┐
           │ 单元  277 个（275 跑 + 2 留给沙箱任务）  │  16 个文件，每个 PR
           └───────────────────────────────────────┘
```

| 层 | 数量 | 覆盖重点 |
|---|---|---|
| 单元（Vitest） | 277 | docker-gate 策略 72、模板 schema 与构建 61、8 模板 × 4 风格 42、构建 14、补丁 11、异常恢复 10、意图修正 9、JSX 提取 9、种子 9、版本 diff 7、数据库查询 7、工作台 reducer 7、srcdoc 行号不变 6、限流 6、SSE 解析 4、真实请求体（`thinking: disabled`）3 |
| 沙箱（真实 Docker） | 55 + 14 | 恶意代码探针、gate 策略、完整链路；经 gate 的真实容器构建 |
| E2E（Playwright，`LLM_MOCK=1`） | 25 | 创建、刷新持久化、改配置、补丁、自动修复、修复失败回退、版本恢复（桌面 + 手机）、分享、下载、访客隔离、停止、手机布局、风格主题（8 模板 375px 无横向溢出） |
| 线上冒烟（真实模型） | 13 | 健康检查 + 两个应用各六项核心行为 |

**为什么这样分层**：越往下越快、越确定、越便宜，所以放在每个 PR 上；真实模型的不确定性只在最上层出现，并且只断言稳定的行为。mock 模式（`LLM_MOCK=1`）让 E2E 不需要密钥，fork 出来的 PR 也能跑。

---

## 7. 低成本模型下的质量策略

只用 DeepSeek Flash（模板路径估算约 $0.0013 / 次，自由生成约 $0.005 / 次，非高峰价）。我们的判断是：**不赌模型能力，用工程手段换稳定性**。

1. **模板优先、配置驱动**：8 个精修模板（待办、记账、表单、看板、落地页、仪表盘、小游戏、记录管理），模型只输出几 KB 的配置 JSON。
2. **多步短输出 + 严格校验**：每一步都是小 JSON，用 zod 校验，失败就把错误喂回去重试。
3. **自动修复闭环**：源码检查、构建、运行时三道检查，错误带行号，修复最多 4 轮，失败回退。
4. **补丁式修改**：SEARCH/REPLACE，精确匹配失败时按行宽松匹配，再失败才整页重写。
5. **一套模板 × 多套主题**：风格只是一组 CSS 变量，换风格不调用模型、不花 token。

---

## 8. 关键取舍

| 选择 | 理由 | 代价 |
|---|---|---|
| 服务端一次性容器构建，浏览器 iframe 运行 | 构建隔离可证明；产物仍是单文件，可秒开、可下载 | 每次构建多一次容器启动；运行时隔离依赖浏览器沙箱 |
| 自写 docker-gate，而不是 socket-proxy 或 rootless | 能检查请求体；不改宿主机，随时可回滚 | gate 仍以 root 持有 socket |
| 恢复 = 新建版本 | 不丢任何历史，恢复可撤销 | 版本数量增长更快 |
| 沙箱故障不交给模型修 | 修也没用，还浪费预算和 token | 需要准确区分源码错误和基础设施故障 |
| 重启后标记中断，而不是续跑 | 避免重复扣费、重复建版本 | 用户需要手动点一次重试 |
| PR 门禁全部用 mock | 确定、免费、不需要密钥 | 模型行为的回归靠每日冒烟发现，有最多一天的延迟 |
| 单文件 `App.jsx` | 修复依赖行号，补丁定位简单，适合低成本模型 | 规模上限约 3 万字符，不支持多页面工程（有意不做） |
| 匿名访客 + 恢复码 | 评审打开即用 | 没有真正的账号体系 |
| SQLite + 单机 Docker Compose | 零运维，流式生成不受 Serverless 时长限制 | 只能单实例；进程内锁不支持水平扩展 |
| 手写状态机 | 三步流程透明，状态全部在 `messages` 表里 | 流程变复杂时需要迁移到 LangGraph 等框架 |

---

## 9. 已知限制（如实说明）

- **单台服务器**：没有高可用；SQLite 和进程内锁只支持单实例。服务器宕机期间站点不可用（Live smoke 第二天会报红）。
- **模型质量**：DeepSeek Flash 写长代码不稳定。模板路径只让模型填配置，比较稳；自由生成路径要模型写整页代码，更依赖修复和回退兜底。真实模型的长期成功率还没有系统统计（`npm run usage` 可以从 `llm_calls` 汇总）。
- **单文件 App.jsx**：多页面、多文件工程有意不做。构建沙箱本身已经支持多文件，需要扩展提示词与补丁机制。
- **docker-gate 仍挂宿主机 socket**：攻击面已缩小到一个 150 行的白名单服务，但没有消除。
- **运行时隔离在浏览器**：服务端沙箱负责构建；生成的应用运行在无同源权限的 iframe 里。
- **证书**：IP 证书约 6 天有效，依赖 cron 自动续期；没有域名。
- **CPU 上限**只做了配置检查，没有压测探针。
- **偶发测试失败**：main 上有过一次 E2E 01 偶发失败（角色卡片定位器同时匹配到 2 个元素，[运行记录](https://github.com/tanyouqing/atoms-copy/actions/runs/46408789670)），之后的运行都通过，定位器还需要收紧。
- **localStorage 垫片**只在 Chromium 中验证过，Safari 和 Firefox 待验证。
- 没有做：Remix、代码在线编辑、生成应用自带后端、一键部署到子域名。

---

## 10. 下一步

1. **把 gate 的 root 去掉**：宿主机改用 rootless Docker，或给构建容器换 gVisor 运行时。
2. **运行时也放到服务端**：可选的 headless 运行检查容器，让运行时 QA 不依赖用户浏览器。
3. **多文件 React 工程与代码在线编辑**：扩展提示词与多文件补丁。
4. **质量数据飞轮**：统计真实模型的成功率和修复轮次，把高质量的自由生成结果沉淀为新模板。
5. **点选编辑**：在预览里点元素直接提修改，补丁定位更准。
6. **可扩展**：SQLite 换 Postgres，进程内锁换 Redis，流水线迁移到支持断点续跑的编排框架。

---

## 11. 救援阶段时间线（2026-11-30，全部经 PR 合并、CI 通过）

| 时间（UTC） | PR | 内容 |
|---|---|---|
| 06:09 | [#14](https://github.com/tanyouqing/atoms-copy/pull/14) | HTTPS（IP 证书）+ 浏览器入口诊断脚本 |
| 07:35 | [#15](https://github.com/tanyouqing/atoms-copy/pull/15) | 证书续期与 HTTPS 检查的健壮性修复 |
| 07:36 | [#16](https://github.com/tanyouqing/atoms-copy/pull/16) | CI 门禁 |
| 07:45 | [#17](https://github.com/tanyouqing/atoms-copy/pull/17) | React 生成物 + 一次性 Docker 构建容器 |
| 10:38 | [#19](https://github.com/tanyouqing/atoms-copy/pull/19) | docker-gate、55 项隔离证明进 CI、异常恢复 |
| 10:50 | [#20](https://github.com/tanyouqing/atoms-copy/pull/20) | nginx 按请求解析 upstream（上线时遇到的真实 502） |
| 11:22 | [#21](https://github.com/tanyouqing/atoms-copy/pull/21) | 版本时间线、diff、非破坏式恢复 |
| 11:54 | [#22](https://github.com/tanyouqing/atoms-copy/pull/22) | 线上每日冒烟（真实浏览器 + 真实模型） |
| 12:21 | [#23](https://github.com/tanyouqing/atoms-copy/pull/23) | 修复冒烟发现的 hydration 前输入丢失 |
| 12:39 | [#24](https://github.com/tanyouqing/atoms-copy/pull/24) | 冒烟脚本先开始游戏再检查棋盘；随后线上 13/13 通过 |

---

## 12. AI 工具使用

- **方案与规格**：Claude 产出技术方案，再写成给编码智能体的规格文档（`CLAUDE.md` + `docs/01–22`）。每次改方向都先写文档（如 19、20、22），再写代码。
- **编码**：Claude Code 按任务清单分阶段实现，每个阶段一个 PR，由 CI 把关；人工审阅 PR，在服务器上部署，并验证真实模型的效果。
- **账单**：`<待补充截图>`

## 13. 延伸阅读

[README](../README.md) · [架构](04-architecture.md) · [智能体流水线与全部提示词](07-agent-pipeline.md) · [React 与构建沙箱](19-react-build-sandbox.md) · [隔离与异常恢复](20-isolation-and-recovery.md) · [版本恢复](22-version-restore.md) · [CI](17-ci.md) · [HTTPS 与浏览器入口](16-browser-access-https.md)
