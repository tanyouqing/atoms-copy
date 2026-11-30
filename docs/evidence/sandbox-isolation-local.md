# 构建沙箱隔离证明

- 时间：2026-11-30T10:23:25.031Z
- Docker：29.9.3（API 1.56，linux/amd64，内核 6.18.44-fc-v880）
- 镜像：atoms-sandbox:latest
- 限制：内存 512MB，CPU 1，进程 64，超时 20000ms，/tmp 16MB

## A. 恶意代码探针（与线上构建容器相同的 HostConfig）

✓ [A] 以非 root 用户运行 — uid=1000 gid=1000
✓ [A] 没有任何 capability — CapEff=0000000000000000 CapBnd=0000000000000000
✓ [A] no-new-privileges 生效 — NoNewPrivs=1
✓ [A] seccomp 过滤生效（宿主支持时） — Seccomp=2（2 = filter 模式）
✓ [A] 容器里看不到 Docker socket — /var/run/docker.sock 不存在
✓ [A] 提权失败：setuid(0) / chown root — setuid → EPERM，chown → EPERM
✓ [A] cgroup 限制在容器内可见 — memory=536870912 pids.max=64
✓ [A] 只有回环网卡 — 网卡：lo
✓ [A] DNS 解析失败 — dns.lookup(example.com) → EAI_AGAIN
✓ [A] HTTP 外联失败 — fetch(http://1.1.1.1) → ENETUNREACH
✓ [A] TCP 外联失败（公网 / Docker 宿主 / 云元数据） — 1.1.1.1:443 → ENETUNREACH；172.17.0.1:2375 → ENETUNREACH；169.254.169.254:80 → ENETUNREACH
✓ [A] 改不了沙箱自身代码 — 写 /opt/sandbox/build.mjs → EROFS
✓ [A] 写不了系统文件 / 根目录 / 家目录 — /etc/passwd → EROFS；/pwned → EROFS；/home/node → EROFS
✓ [A] /tmp 可写（esbuild 需要） — /tmp/ok.txt → written
✓ [A] /tmp 不能执行（noexec） — 执行 /tmp/x.sh → EACCES
✓ [A] /tmp 容量被限制在 16MB — 写满 /tmp：15MB 后 ENOSPC
✓ [A] fork 炸弹被进程数上限（64）挡住 — 成功启动 57 个子进程后失败：spawn failed
✓ [A] 内存耗尽被 OOM 杀掉（上限 512MB） — OOMKilled=true 退出码=137，最后输出 {"allocatedMb":384}，用时 552ms
✓ [A] 死循环在 20s 墙钟超时后被强制停止 — timedOut=true 用时 20316ms 退出码=137
✓ [A] 每个探针容器事后都被删除 — 已删除 / 已删除 / 已删除 / 已删除 / 已删除 / 已删除

## B. docker-gate 策略（经过闸门的 Docker API 调用）

✓ [B] 拒绝：特权容器 Privileged — HTTP 403
✓ [B] 拒绝：挂载宿主机根目录 Binds /:/host — HTTP 403
✓ [B] 拒绝：Mounts 挂载 docker.sock — HTTP 403
✓ [B] 拒绝：使用宿主机网络 NetworkMode host — HTTP 403
✓ [B] 拒绝：加 capability CapAdd SYS_ADMIN — HTTP 403
✓ [B] 拒绝：关闭 seccomp — HTTP 403
✓ [B] 拒绝：共享宿主机 PID 命名空间 — HTTP 403
✓ [B] 拒绝：映射宿主机设备 — HTTP 403
✓ [B] 拒绝：换成别的镜像 — HTTP 403
✓ [B] 拒绝：换成任意命令 sh -c — HTTP 403
✓ [B] 拒绝：覆盖 Entrypoint — HTTP 403
✓ [B] 拒绝：以 root 运行 — HTTP 403
✓ [B] 拒绝：可写根文件系统 — HTTP 403
✓ [B] 拒绝：去掉内存上限 — HTTP 403
✓ [B] 拒绝：进程数上限放到 100000 — HTTP 403
✓ [B] 拒绝：注入额外环境变量 — HTTP 403
✓ [B] 拒绝：不带 atoms-build- 前缀的容器名 — HTTP 403
✓ [B] 拒绝：exec 进入容器 — HTTP 403
✓ [B] 拒绝：启动非构建容器 — HTTP 403
✓ [B] 拒绝：删除非构建容器 — HTTP 403
✓ [B] 拒绝：查看非构建容器 — HTTP 403
✓ [B] 拒绝：拉取镜像 /images/create — HTTP 403
✓ [B] 拒绝：构建镜像 /build — HTTP 403
✓ [B] 拒绝：创建数据卷 /volumes/create — HTTP 403
✓ [B] 拒绝：读取宿主信息 /info — HTTP 403
✓ [B] 拒绝：列出镜像 /images/json — HTTP 403
✓ [B] 拒绝：创建网络 /networks/create — HTTP 403
✓ [B] 拒绝：带版本前缀的 exec /v1.43/containers/{id}/exec — HTTP 403
✓ [B] 放行：合法的构建容器规格 — 创建成功 703d2f63bd74
✓ [B] 列容器时只能看到构建容器 — 返回 1 个，均带 atoms.sandbox=build，看不到非构建容器
✓ [B] 放行：删除构建容器 — HTTP 200

## C. 完整链路：app → runner（非 root，无 socket）→ docker-gate → 一次性容器

✓ [C] runner 经 gate 访问 Docker — health: ok=true dockerApi=gate
✓ [C] React 应用在隔离容器里构建成功 — ok=true 容器=9b020f304294 用时 268ms 产物 3125 字节
✓ [C] 语法错误带行号返回（不是沙箱故障） — ok=false infra=false 第 2 行：Unexpected ";"
✓ [C] 结束后没有残留的构建容器 — 残留 0 个

**结果：55/55 通过**（用时 23.2s）
