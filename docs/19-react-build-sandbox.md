# 19 · React 生成物与服务端构建沙箱

> 本文是生成物形态与构建链路的专项文档，与 04 / 07 / 09 冲突时以本文为准。隔离边界（docker-gate、加固项、隔离证明）与异常恢复见 [20](20-isolation-and-recovery.md)，冲突时以 20 为准。

## 1. 为什么改

评审反馈：生成物不是 React，而且只在浏览器 iframe 里执行，没有真实的服务端执行沙箱。本阶段把两件事一起解决：

- **生成物是 React 18 应用**：模型只写 `App.jsx`（函数组件 + Hooks + JSX），与只读的共享组件库 `kit.jsx` 一起打包。
- **每次生成都在服务端一次性 Docker 容器里构建**：esbuild 在无网络、只读、非 root、限资源的容器里运行，产物（单文件 HTML）才进入预览与分享。

模板优先、配置驱动的策略不变：8 个模板都已改写为 React（`templates/<id>/App.jsx`），模型仍然只填配置 JSON。

## 2. 源码与产物

```
AppSource = {
  files:    { "App.jsx": "...", "kit.jsx": "..." },   // 模板应用的 App.jsx 来自 templates/<id>/App.jsx
  shell:    { lang, title, config, themeHead, bodyClass, css, usesChart, pixelFont },   // 外壳参数
  editable: ["App.jsx"],                              // 模型只能改 App.jsx
}
```

- `kit.jsx`（`templates/_shared/kit.jsx`）：Page / Header / Modal / Confirm / EmptyState / Shortcuts / toast / usePersistent / CSV 等，模板和自由生成的应用共用。
- 外壳（`src/lib/build/shell.ts`）：`<head>` 里放 Tailwind、React 18.3.1 UMD（jsDelivr，预览时替换为自托管的 `public/vendor/`）、主题样式、`window.APP_CONFIG`；打包代码插在独占一行的 `/*__ATOMS_BUNDLE__*/` 处。用到 `window.Chart` 时自动引入 Chart.js。
- 构建时 `react` / `react-dom` 映射到 `window.React` / `window.ReactDOM`，入口自动用错误边界包住 `<App />` 并挂载到 `#root`。
- 换风格只换 `shell.config.theme` 与 `themeHead`，重新构建即可，不调用模型。

数据库（`versions`）：`html` = 构建产物；`files_json` = AppSource；`build_json` = 构建元数据（`bundleLine`、source map、沙箱信息、耗时与大小）。迁移 `drizzle/0001_react_build.sql`。旧版本（单文件 HTML）没有 `files_json`，仍能预览、回滚、分享。

## 3. 构建链路

```
pipeline ──► buildApp（src/lib/build/index.ts）
               1. checkSource：源码静态检查（§4）
               2. runBuild（client.ts）
                    BUILD_MODE=docker ─► POST http://runner:7070/build ─► runner.mjs ─► docker-gate（docs/20 §2）
                                                                            docker create/start/wait/logs/rm
                                                                            一次性容器：node build.mjs
                    BUILD_MODE=local  ─► 本机子进程 node sandbox/build.mjs（开发 / CI / E2E）
               3. 返回 { html, meta } 或 { errors（带 file/line/col） }
```

- `sandbox/build.mjs`：输入 `{files, entry, shell}`（容器里经环境变量 `ATOMS_JOB` = base64(gzip(JSON)) 传入，本机经 stdin），esbuild 在内存里打包（虚拟文件插件，不读写磁盘），stdout 输出一行 JSON。容器和本机跑的是同一个脚本。
- `sandbox/runner.mjs`：只用 Node 内置模块，经 `docker-gate` 调 Docker Engine API（runner 自己不挂 socket、以 uid 1000 运行）；容器规格在 `sandbox/spec.mjs`。并发 2、排队 8，超出返回 busy；每次构建结束（含超时、出错）都强制删除容器，启动时再清理上次异常退出遗留的 `atoms.sandbox` 容器。可选 `RUNNER_TOKEN`（请求头 `x-runner-token`）。

### 3.1 构建容器的限制

| 项 | 值 |
|---|---|
| 网络 | `NetworkMode: none` |
| 根文件系统 | 只读；`/tmp` 为 16MB `noexec,nosuid,nodev` tmpfs |
| 用户 | `1000:1000`（非 root），`CapDrop: ALL`，`no-new-privileges` |
| 内存 | 512MB（不允许 swap），OOM 时报"内存超过上限" |
| CPU / 进程 | 1 核；`PidsLimit` 64；`nofile` 256 |
| 超时 | 20 秒墙钟，超时强制 kill，报"构建超过 20 秒未完成" |
| 挂载 | 不挂载任何宿主机目录；结果从 stdout 读回 |

限制值可用 `SANDBOX_MEMORY_MB` / `SANDBOX_CPUS` / `SANDBOX_PIDS` / `SANDBOX_TIMEOUT_MS` 调整。每次构建的沙箱信息（kind、镜像、容器 id、退出码、OOM、耗时、限制）存进 `build_json`，并在工作台工程师卡片里显示（"Docker 隔离容器 · React 18 · esbuild · 无网络"）。

### 3.2 降级

runner 不可用（容器没起来、Docker 出错）时：`BUILD_FALLBACK=local`（默认）退回本机子进程构建，结果标 `sandbox.fallback=true`，界面显示"本机进程（沙箱不可用）"；`BUILD_FALLBACK=off` 时直接报 `BUILD_UNAVAILABLE`。主流程稳定优先，所以线上默认开启降级；`/api/health` 的 `build.runner.ok` 可以确认 runner 是否在工作。

## 4. 源码静态检查（`src/lib/build/source-check.ts`）

在送进沙箱之前，只检查可修改的文件（App.jsx）。去掉注释和字符串后匹配：`fetch(`、`XMLHttpRequest`、`WebSocket` / `EventSource`、`sendBeacon(`、动态 `import(`、`eval(` / `new Function(`、自行挂载（`createRoot(` / `ReactDOM.render(`），以及长度上限 60000 字符。命中即返回带行号的 `static` 错误，进入修复流程。构建器本身另外拒绝 `react` / `react-dom` / 项目内文件以外的任何导入。

## 5. 报错位置映射

- 构建错误：esbuild 直接给出 `file` / `line` / `col`。
- 运行时错误：iframe 报告的是产物 HTML 的行列。`mapRuntimeErrors`（`src/lib/build/sourcemap.ts`）用 `build_json` 里的 source map 映射回源文件：优先 App.jsx 的位置，否则第一个能映射的位置；只有调用栈时跳过 vendor 帧；落在外壳里的位置去掉行号。修复提示词因此总是指向 App.jsx 的真实行号（[07](07-agent-pipeline.md) §8.2）。

## 6. 测试

- `tests/unit/build.test.ts`：本机模式打包、语法错误行号、拒绝非白名单导入、Chart.js 自动引入、source map 映射、源码检查、外壳转义、修复提示词。
- 同一文件里的"Docker 构建沙箱（真实 runner）"用例：设置 `TEST_RUNNER_URL=http://localhost:7070` 时运行，断言 `sandbox.kind === "docker"`、无降级、限制项齐全，以及容器内语法错误的行号。
- E2E 默认本机构建；设置 `BUILD_MODE=docker BUILD_RUNNER_URL=http://localhost:7070 BUILD_FALLBACK=off` 可让全部 23 个用例走真实容器。
- 隔离证明（容器内尝试联网 / 写文件 / fork 炸弹 / 内存耗尽 / 死循环，以及 docker-gate 策略）：`scripts/sandbox-isolation.mjs`，CI 的 `sandbox` 任务，见 [20](20-isolation-and-recovery.md) §4。

## 7. 已知限制

- ~~runner 挂载了 Docker socket~~：已改为只有 docker-gate 挂载 socket，按请求体白名单放行（[20](20-isolation-and-recovery.md) §2）。
- 生成应用的运行仍在浏览器 iframe 里（`sandbox="allow-scripts"`，不加 `allow-same-origin`）；服务端沙箱负责构建这一步的执行隔离。
