# 21 · 上线隔离加固与异常恢复（服务器操作步骤）

> 适用于已经按 docs/18 上线了 React + Docker 构建沙箱的服务器。全程约 10 分钟，大部分时间在构建镜像。
> 这次更新：新增 `docker-gate` 服务（唯一挂载 Docker socket 的服务），`runner` 改为非 root、不再挂载 socket，
> 服务之间分成三段网络；数据库结构不变，可以随时回滚。原理见 [20-isolation-and-recovery.md](20-isolation-and-recovery.md)。

## 0. 登录服务器，进入项目目录

```bash
cd ~/JiahaoCAO/atoms-copy
git status --short        # 应该没有输出；有本地改动先 git stash
```

## 1. 备份数据库（10 秒）

```bash
mkdir -p backups
docker compose stop app
cp -a data "backups/data-before-gate-$(date +%F-%H%M)"
docker compose start app
```

## 2. 拉取新代码

PR 合并到 main 之后：

```bash
git checkout main && git pull
```

想在合并前先试：`git fetch origin claude/project-thread-l2skmu && git checkout claude/project-thread-l2skmu`（试完回到 main：`git checkout main`）。

## 3. 构建并启动

```bash
docker compose up -d --build
```

- 会重新构建 `atoms-sandbox` 镜像（多了 gate 和策略文件），新建 `docker-gate` 容器，以非 root 身份重建 `runner`，并创建 `build`、`dockerapi` 两个内部网络。
- `.env` 不需要改。原来的 `RUNNER_TOKEN`、`SANDBOX_*`、`NPM_REGISTRY` 照常生效；`COMPOSE_FILE` 会照常带上 HTTPS 配置。
- 如果提示 `network ... was found but has incorrect label` 之类的网络错误，先 `docker compose down`（不会删数据，数据在 `./data`）再 `docker compose up -d --build`。

## 4. 验证（每一步都应看到对应结果）

```bash
# 4.1 四个服务都在运行：app、runner、docker-gate、nginx
docker compose ps

# 4.2 runner 经 gate 访问 Docker：日志里 "dockerApi":"gate docker-gate:2375"
docker compose logs runner --tail 3
docker compose logs docker-gate --tail 3          # 能看到 "event":"listen"

# 4.3 健康检查：build.runner.ok 为 true，build.runner.dockerApi 为 "gate"
curl -sk https://118.196.109.22/api/health; echo
```

4.3 期望输出（节选）：

```json
"build":{"mode":"docker","fallback":"local","runner":{"ok":true,"image":"atoms-sandbox:latest","dockerApi":"gate", ...}}
```

```bash
# 4.4 runner 不再是 root，也看不到 Docker socket
docker compose exec runner sh -c 'id; ls -l /var/run/docker.sock'
#   期望：uid=1000(node) ...   以及   ls: cannot access '/var/run/docker.sock': No such file or directory

# 4.5 app 连 gate 都找不到（不在同一网络）
docker compose exec app node -e 'fetch("http://docker-gate:2375/_ping").then(r=>console.log("能连上（不对）",r.status)).catch(e=>console.log("连不上（正确）",e.cause&&e.cause.code))'
#   期望：连不上（正确） EAI_AGAIN 或 ENOTFOUND

# 4.6 即使从 runner 内部，也创建不了特权容器
docker compose exec runner node -e 'fetch("http://docker-gate:2375/containers/create?name=atoms-build-x-abcdef",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({Image:"atoms-sandbox:latest",Cmd:["sh"],HostConfig:{Privileged:true,Binds:["/:/host"]}})}).then(async r=>console.log(r.status,await r.text()))'
#   期望：403 {"message":"docker-gate: create 被拒绝：命令必须是 node /opt/sandbox/build.mjs；……不允许的 HostConfig.Binds；……不允许 Privileged；……"}

docker compose logs docker-gate --tail 2          # 能看到刚才那次 "event":"deny"
```

然后用浏览器打开 https://118.196.109.22/ 生成一个应用，工程师的构建卡片应显示"Docker 隔离容器"；展开"查看构建详情"能看到"Docker 访问：gate""禁止提权：true""seccomp：default"。

```bash
docker ps -a --filter label=atoms.sandbox        # 生成结束后应该是空表（容器已删除）
```

## 5. 在服务器上跑一遍隔离证明（可选，约 30 秒，推荐截图留档）

服务器上不需要装 Node，用沙箱镜像跑。`--network none` 让外层容器本身也不联网；需要访问 socket，所以用 root：

```bash
docker run --rm --network none --user 0:0 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD":/w:ro -w /w \
  -e GATE_LOG=0 \
  atoms-sandbox:latest node scripts/sandbox-isolation.mjs | tee "backups/sandbox-isolation-$(date +%F).md"
```

最后一行应是 `**结果：55/55 通过**`。它会在服务器的真实 Docker 上证明：死循环 20 秒后被杀、联网全部失败、写不了宿主机和只读路径、fork 炸弹被 64 个进程上限挡住、内存耗尽被 OOM 杀掉、gate 拒绝特权容器 / 挂载宿主机 / exec 等，以及事后没有残留容器。

同样的检查在 GitHub 的 CI（`CI / sandbox`）里每个 PR 都会跑，报告在该次运行的 Summary 页面和 `sandbox-isolation-report` 附件里。

## 6. 异常恢复的手动验证（可选）

```bash
# 6.1 服务重启不会留下一直转圈的卡片：
#     浏览器里发一条需求，看到"正在编写代码…"时执行：
docker compose restart app
#     刷新页面：那一轮的卡片变成"失败"，下面有红色提示
#     "服务重启，上一轮生成被中断。当前版本没有变化，可以点重试重新发送。"和重试按钮。

# 6.2 沙箱不可用时自动降级：
docker compose stop docker-gate
#     生成一个应用：构建卡片显示"本机进程（沙箱不可用）"，应用照常可用
docker compose start docker-gate
#     再生成一次：恢复"Docker 隔离容器"
```

## 7. 回滚（如需）

```bash
git log --oneline -3                                     # 找到更新前的提交
git checkout <更新前的提交> && docker compose up -d --build --remove-orphans
```

`--remove-orphans` 会删掉旧版本里没有的 `docker-gate` 容器。数据库结构没变，不需要回滚数据。

## 8. 常见问题

| 现象 | 处理 |
|---|---|
| health 里 `runner.ok:false`，runner 日志 `connect ECONNREFUSED` / `getaddrinfo ... docker-gate` | gate 没起来：`docker compose logs docker-gate`；再 `docker compose up -d` |
| gate 日志 `connect EACCES /var/run/docker.sock` | gate 需要以 root 打开 socket（compose 里已写 `user: "0:0"`）；确认 socket 在 `/var/run/docker.sock`（`ls -l /var/run/docker.sock`） |
| gate 日志不断出现 `"event":"deny"` 且构建失败 | runner 与 gate 版本不一致（镜像没重建）：`docker compose build --no-cache runner docker-gate && docker compose up -d` |
| 卡片显示"本机进程（沙箱不可用）" | runner 或 gate 没起来，按上两行排查；主流程不受影响 |
| 构建卡片"构建沙箱异常：构建超过 20 秒未完成（已重试一次）" | 服务器负载太高。`.env` 设 `SANDBOX_TIMEOUT_MS=40000` 后 `docker compose up -d` |
| 内存紧张（2GB 以下） | `.env` 设 `SANDBOX_MEMORY_MB=256`、`RUNNER_CONCURRENCY=1`，或按 docs/10 §6 加 swap |
