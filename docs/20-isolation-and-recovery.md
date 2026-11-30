# 20 · 隔离边界与异常恢复

> 本文是构建沙箱安全边界与失败恢复的专项文档，与 19 冲突时以本文为准。目标是让"隔离"和"恢复"都**可验证**：每一条都有对应的自动化测试，并在 CI 里跑。

## 1. 威胁模型与信任边界

| 组件 | 接触什么 | 被攻破的后果 | 如何限制 |
|---|---|---|---|
| 生成的 App.jsx | 模型输出，不可信 | — | 源码检查（19 §4）→ 只在构建容器里被 esbuild 解析；运行只在浏览器 iframe（无 `allow-same-origin`） |
| 构建容器（build.mjs） | 不可信源码 | 只能在容器内作恶 | 无网络、只读、uid 1000、无 capability、no-new-privileges、默认 seccomp、内存 / CPU / 进程 / 时间 / tmpfs 上限（§3） |
| app（Next.js） | 公网请求、DeepSeek Key、SQLite | 能调用 runner 的 `POST /build` | 没有 Docker 权限；只能经内部 `build` 网络访问 runner |
| runner | 来自 app 的构建请求 | 能经 gate 创建**符合策略**的构建容器 | 非 root、无 socket、无 capability、只读、128MB；只能访问 gate |
| docker-gate | Docker socket | 等同宿主机 root | 只在内部 `dockerapi` 网络监听，只有 runner 能连；请求体白名单校验（§2）；无 capability、只读、64MB |

esbuild 只解析和打包源码，**不执行**它。§4 的探针模拟的是更坏的情况："构建器被攻破、容器里跑任意代码"，证明即便如此也出不了容器。

```
          公网                      default 网络           build（internal）         dockerapi（internal）
浏览器 ──▶ nginx :80/443 ──▶ app :3000 ──────────────▶ runner :7070 ────────────▶ docker-gate :2375 ──▶ /var/run/docker.sock
                              │ (DeepSeek)               uid 1000，无 socket         唯一挂载 socket                │
                              ▼                                                      按策略放行                     ▼
                         SQLite ./data                                                               一次性构建容器（无网络）
```

app 不在 `dockerapi` 网络上，连 gate 的域名都解析不到（部署验证 §6 第 4 步）。

## 2. docker-gate：Docker API 策略闸门

`sandbox/docker-gate.mjs`，Node 内置模块实现，约 150 行。

**为什么不用现成的 socket 代理**：常见的 docker-socket-proxy 按接口类别放行（例如 `CONTAINERS=1 POST=1`），但"能创建容器"本身就够提权了——`POST /containers/create {"HostConfig":{"Privileged":true,"Binds":["/:/host"]}}` 就能拿到宿主机。必须看请求体。**为什么不用 rootless Docker**：要改宿主机 Docker 安装方式、cgroup v2 委派、存储驱动，对一台手工维护的单机服务器风险更大；gate 不改宿主机任何配置，可以随时回滚。rootless 仍是可选的下一步（§7）。

放行的调用（其余一律 403，并记一行日志，不记请求体）：

| 方法 | 路径 | 条件 |
|---|---|---|
| GET/HEAD | `/_ping` | — |
| GET | `/images/<SANDBOX_IMAGE>/json` | 只能查沙箱镜像 |
| GET | `/containers/json` | 调用方的过滤条件被丢弃，强制只列 `atoms.sandbox=build` |
| POST | `/containers/create?name=atoms-build-*` | 请求体通过 `checkCreate`（下表） |
| POST | `/containers/{id}/start` \| `wait` \| `kill` | 目标容器带 `atoms.sandbox=build` 标签；start 不允许带请求体；kill 固定 SIGKILL |
| GET | `/containers/{id}/json` \| `logs` | 同上；logs 参数固定为 `stdout=1&stderr=1`（不能 follow） |
| DELETE | `/containers/{id}` | 同上 |

**`checkCreate`（`sandbox/spec.mjs`）是白名单**：只允许列出的字段，出现 `Binds`、`Mounts`、`Devices`、`CapAdd`、`PidMode`、`Entrypoint`、`Volumes`、`Sysctls` 等任何其他字段都拒绝。逐项要求：

| 字段 | 要求 |
|---|---|
| Image / Cmd | 必须是 `SANDBOX_IMAGE` 与 `node /opt/sandbox/build.mjs`（runner 被攻破也只能跑构建脚本） |
| User | `1000:1000` |
| Env | 只允许 `ATOMS_JOB`、`NODE_ENV` |
| 网络 | `NetworkDisabled: true` + `NetworkMode: none` |
| Labels / 容器名 | `atoms.sandbox=build`；名字 `atoms-build-*` |
| Privileged / ReadonlyRootfs | `false` / `true` |
| CapDrop / SecurityOpt | 包含 `ALL` / 必须有 `no-new-privileges`，不允许任何其他选项（seccomp、AppArmor 保持 Docker 默认，不能 unconfined） |
| IpcMode | `private` 或 `none` |
| Memory / MemorySwap | 0 < Memory ≤ 2048MB，且 MemorySwap = Memory（禁 swap） |
| NanoCpus / PidsLimit | ≤ 2 核 / 1~256 |
| Tmpfs | 只能是 `/tmp`，必须 `noexec,nosuid,nodev` 且 size ≤ 64m |
| Ulimits / OomScoreAdj / LogConfig | 只允许 nofile ≤ 1024 / 0~1000 / json-file + max-size |
| AutoRemove、TTY、stdin | 都不允许 |

runner 和 gate 用的是同一个 `buildSpec` / `checkCreate`，策略只有一份。

## 3. 构建容器的限制（在 19 §3.1 基础上加固）

| 项 | 值 | 本阶段变化 |
|---|---|---|
| 网络 | `NetworkMode: none`，只有 lo | — |
| 根文件系统 | 只读；`/tmp` 16MB `noexec,nosuid,nodev` tmpfs | tmpfs 容量可配 `SANDBOX_TMPFS_MB` |
| 用户 / 权限 | uid 1000，`CapDrop: ALL`，`no-new-privileges` | — |
| 系统调用 | Docker 默认 seccomp（filter 模式） | 新增：gate 禁止 unconfined，探针验证 `Seccomp: 2` |
| IPC | `private` | 新增 |
| 内存 | 512MB，禁 swap，`OomScoreAdj 1000`（宿主内存紧张时先杀它） | 新增 OomScoreAdj |
| CPU / 进程 / 文件 | 1 核；64 个进程（含线程）；nofile 256 | — |
| 时间 | 20 秒墙钟，超时 SIGKILL | — |
| 回收 | 无论成功失败都 `rm -f`；runner 启动时清理遗留容器 | — |

runner / gate 服务本身：`read_only`、`cap_drop: ALL`、`no-new-privileges`、`mem_limit`、`pids_limit`；runner 改为 uid 1000。

## 4. 隔离证明

### 4.1 恶意代码探针（`scripts/sandbox-isolation.mjs`）

在与线上**相同 HostConfig** 的容器里（`buildSpec`，只把命令换成探针；探针直连 socket，因为 gate 只允许 build.mjs 这一条命令）运行故意作恶的代码：

| 探针 | 期望 |
|---|---|
| 身份 | uid/gid 1000；CapEff/CapBnd 全 0；NoNewPrivs 1；Seccomp 2；看不到 docker.sock；`setuid(0)`、`chown root` 都是 EPERM；cgroup 里的内存 / 进程上限与配置一致 |
| 联网 | 只有 lo；DNS 失败；`fetch(http://1.1.1.1)`、TCP 1.1.1.1:443、Docker 宿主 172.17.0.1:2375、云元数据 169.254.169.254 全部不通 |
| 写文件 | `/opt/sandbox/build.mjs`、`/etc/passwd`、`/`、`/home/node` 全部 EROFS；`/tmp` 可写但不能执行（EACCES）；写满 `/tmp` 在 16MB 处 ENOSPC |
| fork 炸弹 | 循环 spawn 子进程，在 64 个进程（含 Node 自身线程）以内失败 |
| 内存耗尽 | 不断申请并写入 32MB Buffer，被 cgroup OOM 杀掉（OOMKilled=true，退出码 137） |
| 死循环 | `for(;;){}`，20 秒墙钟超时后被 SIGKILL |
| 清理 | 每个探针容器事后都已删除 |

### 4.2 gate 策略（同一脚本 B 组 + `tests/unit/docker-gate.test.ts`）

经过真实 gate 尝试：特权容器、挂载宿主机根目录、挂载 docker.sock、host 网络、CapAdd、关闭 seccomp、host PID、映射设备、换镜像、换命令、覆盖 Entrypoint、root 用户、可写根、去掉内存上限、PidsLimit 100000、注入 LD_PRELOAD、非 atoms-build- 名字、exec、start / 查看 / 删除非构建容器、拉镜像、build、volumes、networks、/info、/images/json、带版本前缀的 exec —— 全部 403；合法的构建容器可以创建和删除；列容器只能看到构建容器。单元测试另有 72 条（不需要 Docker）。

### 4.3 完整链路（C 组）

启动真实 gate + runner（非 root、无 socket），经 HTTP 构建一个 React 应用：成功、`dockerApi=gate`；语法错误带第 2 行返回且不标为沙箱故障；结束后没有残留容器。

### 4.4 在哪里跑

- **CI**：`.github/workflows/ci.yml` 的 `sandbox` 任务（GitHub 托管 runner 自带 Docker，默认 seccomp）。构建镜像 → 跑探针脚本 → 经 gate 跑 `tests/unit/build.test.ts` 的真实容器用例。报告写进运行摘要（Summary）并作为 `sandbox-isolation-report` 附件保存 30 天。
- **本地 / 服务器**：`docker build -t atoms-sandbox:latest sandbox && node scripts/sandbox-isolation.mjs --out report.md`；服务器上没装 Node 时用沙箱镜像跑，见 [21-deploy-isolation.md](21-deploy-isolation.md) §5。
- 一次本地运行的完整输出：[evidence/sandbox-isolation-local.md](evidence/sandbox-isolation-local.md)（55/55）。

## 5. 异常恢复

| 故障 | 处理 | 用户看到 | 测试 |
|---|---|---|---|
| 源码编译 / 静态检查失败 | 报错（带 App.jsx 行号）交给工程师打补丁再构建，与运行时修复共享 4 轮预算 | 测试员卡片"第 n/4 轮" | E2E 05、06 |
| 4 轮后仍失败 | 版本记为 error 保留在版本列表，当前版本回退到最近 ok 版本；没有则提示重新生成 | "修复失败，已回退到 vN" | E2E 06；`recovery.test.ts` |
| 构建超时 / OOM / 容器崩溃没有输出（沙箱故障） | 标 `infra`，**原样重试一次**；仍失败**不交给模型修**（不是源码问题，修也没用），直接按失败交付并回退 | 构建卡片"构建沙箱异常：…（已重试一次）"，测试员卡片"构建沙箱异常（已自动重试一次），已回退到 vN，这一版保留在版本列表里"；重试成功时构建卡片标"沙箱异常后自动重试 1 次" | `recovery.test.ts` |
| runner 忙（503） | 退避 1s / 2s / 4s 重试，再不行走降级 | 构建卡片"排队 n 次" | `recovery.test.ts` |
| runner / gate 不可用 | `BUILD_FALLBACK=local` 退回 app 容器内子进程构建；`off` 时报 `BUILD_UNAVAILABLE`（可重试） | "本机进程（沙箱不可用）" | `recovery.test.ts` |
| runner 自身重启 | 启动时清理所有 `atoms.sandbox=build` 遗留容器 | — | C 组"无残留" |
| 服务（app）重启 / 崩溃 | 生成只在内存里持锁，进程退出后没人推进。**启动时**（`instrumentation-node.ts`）和**打开项目时**（没有进行中的生成）把遗留的 running 消息置为 error，每个被打断的 turn 补一条可重试的系统错误。pending 版本的"正在检查运行情况"由浏览器继续，不动 | 卡片停在"失败"，一条红色提示"服务重启，上一轮生成被中断。当前版本没有变化，可以点重试重新发送。"+ 重试按钮 | `recovery.test.ts`；手动：插入 running 消息后重启 standalone 服务，已验证 |
| 用户点停止 / 断开 | 中止模型调用与本机构建，卡片标"已停止" | "已停止" | E2E 11 |

为什么不在重启后自动续跑：一轮生成依赖内存里的流式输出与锁，中间状态没有持久化；续跑要重放已花费的模型调用，可能重复扣费、重复建版本。标记中断 + 一键重试更简单可靠（CLAUDE.md §6：主流程更稳、依赖更少）。

## 6. 配置

| 变量 | 服务 | 默认 | 说明 |
|---|---|---|---|
| `DOCKER_GATE_URL` | runner | compose 里为 `http://docker-gate:2375` | 不设则直连 `DOCKER_SOCKET`（只用于本地调试） |
| `GATE_PORT` / `GATE_HOST` | gate | 2375 / 0.0.0.0 | — |
| `GATE_LOG` | gate | 开 | `0` 关闭拒绝日志（测试用） |
| `SANDBOX_TMPFS_MB` | runner | 16 | gate 上限 64 |
| 其余 `SANDBOX_*` | runner | 见 19 §3.1 | gate 有硬上限（内存 2048MB、2 核、256 进程） |

## 7. 已知限制与下一步

- **gate 仍以 root 持有 socket**：它是唯一的高权限组件，攻击面是一个 150 行、只在内部网络监听、只认 runner 的 HTTP 服务。进一步可以：宿主机改用 rootless Docker（gate 拿到的 socket 不再等于宿主机 root），或给构建容器换 gVisor（`runsc`）运行时。两者都要改宿主机，留作可选。
- **生成应用的运行仍在浏览器 iframe 里**（`sandbox="allow-scripts"`）；服务端沙箱负责构建这一步。
- **CPU 上限**只做了配置检查（cgroup 可见），没有专门的压测探针；死循环由墙钟超时兜底。
- 探针在 cgroup v1 与 v2 上都能读到限制值；宿主 Docker 未启用 seccomp 时 seccomp 一项会标"跳过"而不是失败。
