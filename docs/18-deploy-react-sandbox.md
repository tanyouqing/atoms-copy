# 18 · 上线 React 生成 + Docker 构建沙箱（服务器操作步骤）

> 后续更新：docker-gate 与异常恢复的上线步骤见 [21-deploy-isolation.md](21-deploy-isolation.md)。本文的 runner 挂 socket 描述适用于那次更新之前。

> 适用于已经按 docs/10、docs/16 部署过、启用了 HTTPS 的服务器。全程约 10 分钟，大部分时间在构建镜像。
> 这次更新新增一个 `runner` 服务和一个 `atoms-sandbox` 镜像；数据库只新增两列，旧数据不受影响，可以随时回滚。

## 0. 登录服务器，进入项目目录

```bash
cd ~/JiahaoCAO/atoms-copy
git status --short        # 应该没有输出；有本地改动先 git stash
```

## 1. 备份数据库（10 秒）

```bash
mkdir -p backups
docker compose stop app
cp -a data "backups/data-before-react-$(date +%F-%H%M)"
docker compose start app
```

## 2. 拉取新代码

PR 合并到 main 之后：

```bash
git checkout main && git pull
```

想在合并前先试：`git fetch origin claude/project-thread-etrm1y && git checkout claude/project-thread-etrm1y`（试完回到 main：`git checkout main`）。

## 3. 设置 runner 口令（可选，推荐）

app 与 runner 读同一个 `.env`，加一行随机口令即可：

```bash
grep -q '^RUNNER_TOKEN=' .env || echo "RUNNER_TOKEN=$(openssl rand -hex 16)" >> .env
```

`BUILD_MODE` 不用写，compose 默认就是 `docker`。国内服务器 `.env` 里已有 `NPM_REGISTRY` 的话，构建沙箱镜像也会用它。

## 4. 构建并启动

```bash
docker compose up -d --build
```

会构建两个镜像：`atoms-demo`（应用）和 `atoms-sandbox`（runner 与一次性构建容器共用）。`.env` 里的 `COMPOSE_FILE` 会照常带上 HTTPS 配置。

## 5. 验证（每一步都应看到对应结果）

```bash
# 5.1 三个服务都在运行：app、runner、nginx
docker compose ps

# 5.2 runner 已启动，能看到 "event":"listen" 和资源上限
docker compose logs runner --tail 5

# 5.3 健康检查里 build.mode 为 docker，build.runner.ok 为 true
curl -sk https://118.196.109.22/api/health; echo
```

5.3 期望输出类似：

```json
{"ok":true,"db":true,"model":"deepseek-flash","mock":false,"build":{"mode":"docker","fallback":"local","runner":{"ok":true,"image":"atoms-sandbox:latest","limits":{"memoryMb":512,"cpus":1,"pids":64,"timeoutMs":20000,"tmpfsMb":16}}}}
```

然后在浏览器里：

1. 打开 `https://118.196.109.22/`，输入"做一个 2048 小游戏"。工程师卡片里会出现一行**"已在 Docker 隔离容器中构建"**，标签 `Docker 隔离容器 · React 18 · esbuild · 无网络`，展开能看到容器 id、内存 / CPU / 进程上限和耗时。
2. 玩几步 2048，刷新页面，分数和棋盘还在。
3. 新建"做一个待办清单"，加两条、勾掉一条，刷新后仍在。
4. 代码 Tab 里能看到 `App.jsx`、`kit.jsx`、`配置 JSON`、`构建产物`。

服务器上确认构建容器用完即删：

```bash
docker compose logs runner --tail 5                      # 每次构建一行 "event":"build"，带 container id 和耗时
docker ps -a --filter label=atoms.sandbox                # 应该是空表（容器已删除）
```

## 6. 回滚（如需）

```bash
git log --oneline -3                                     # 找到更新前的提交
git checkout <更新前的提交> && docker compose up -d --build
```

新增的两列旧代码不会读，不需要回滚数据库。React 版本在旧代码里仍能预览（存的是构建产物 HTML）。

## 7. 常见问题

| 现象 | 处理 |
|---|---|
| 卡片显示"本机进程（沙箱不可用）" | runner 没起来或口令不一致。`docker compose logs runner`；`.env` 改过口令后要 `docker compose up -d`（重建两个容器） |
| `docker compose logs runner` 报 `connect EACCES /var/run/docker.sock` | runner 需要以 root 访问 socket（compose 里已写 `user: "0:0"`）；确认 Docker 是系统服务，socket 在 `/var/run/docker.sock` |
| health 里 `runner.ok:false`，日志里 `image ... not found` | 沙箱镜像没构建成功：`docker compose build runner` 看报错，多半是 npm 慢，`.env` 设 `NPM_REGISTRY=https://registry.npmmirror.com` 后重试 |
| 构建报"超过 20 秒未完成" | 服务器负载太高。可在 `.env` 设 `SANDBOX_TIMEOUT_MS=40000` 后 `docker compose up -d` |
| 内存紧张（2GB 以下） | `.env` 设 `SANDBOX_MEMORY_MB=256`、`RUNNER_CONCURRENCY=1`，或按 docs/10 §6 加 swap |
| 只想先用本机构建 | `.env` 设 `BUILD_MODE=local` 后 `docker compose up -d`（不推荐，评审要看的是 Docker 沙箱） |
