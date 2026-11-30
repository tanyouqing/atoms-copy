# 16 · 浏览器访问受限排查与 HTTPS 上线教程（一步一步）

> 适用场景：评审反馈「接口可生成 2048，但浏览器入口受限，六项核心行为未完成线上交互验收」。
> 你自己在服务器上执行，全程不需要把 SSH 交给任何人。每一步都有**验证命令**和**预期输出**，对不上就停下来看本步的「不对怎么办」。
>
> 下文用本项目的服务器 IP `118.196.109.22` 举例，对应的 sslip.io 域名是 `118-196-109-22.sslip.io`。换服务器时把 IP 换掉即可。

---

## 先看结论（为什么要做这件事）

1. **代码本身在纯 HTTP、裸 IP 下是好的。** 已经用无头 Chromium 在「非安全上下文」（`window.isSecureContext === false`，和评审访问 `http://118.196.109.22` 的情况一样）下跑完首页、生成、追问修改、刷新恢复、版本切换、分享、下载 7 步，全部通过，控制台 0 报错、0 个失败请求。剪贴板也有 HTTP 兜底。
2. **最可能的原因在评审一侧**：评审用的是自动化浏览器或公司网络，它们经常**不允许打开 `http://` 明文地址或裸 IP**（Chrome「始终使用安全连接」/ HTTPS-Only 模式、公司代理、浏览器类 AI 工具的安全策略）。评审能用接口（curl）调通，正好说明网络可达、只是浏览器入口被拦。
3. **解决办法**：给站点加上受信任的 HTTPS（免费的 Let's Encrypt 证书），把对外链接换成 `https://118.196.109.22/`。原来的 `http://` 链接继续可用，不影响已经发出去的地址。
4. 顺手做了两处代码加固（已在本 PR 中）：
   - 生成进度流（SSE）开头先发 2KB 填充，避免某些代理 / 杀毒软件把进度攒住不转发，表现为「一直卡在生成中」。
   - 浏览器禁用 Cookie 时页面顶部给出明确提示（否则新建项目后打开会 404，看起来像「入口坏了」）。

整体顺序：**诊断（第 1 步）→ 拉代码（第 2 步）→ 放行 443（第 3 步）→ 签证书启用 HTTPS（第 4 步）→ 外网验证（第 5 步）→ 确认自动续期（第 6 步）→ 更新对外链接（第 7 步）**。全部做完大约 30 分钟。

---

## 第 0 步 · 准备

**本步做什么**：确认你能登录服务器、找到项目目录。

```bash
ssh root@118.196.109.22          # 用你平时的方式登录
cd ~/atoms-copy                  # 换成你服务器上的实际项目目录
git log -1 --oneline && docker compose ps
```

**预期输出**：一行提交记录；`docker compose ps` 里 `app` 和 `nginx` 两个容器都是 `Up`（`app` 可能显示 `(healthy)`）。

**不对怎么办**：找不到目录就 `find / -name docker-compose.yml -path '*atoms*' 2>/dev/null`。

> 下面所有命令都在项目根目录执行，并且用 root（或在命令前加 `sudo`）。

---

## 第 1 步 · 诊断：确认问题出在哪

> 第 1 步只读，不改任何东西。**新脚本要等第 2 步拉代码后才有**，所以如果你想先诊断，可以先只做 1.3、1.4（不需要服务器上的新脚本），或者先做第 2 步再回来。

### 1.0 已经从你贴的日志里看出来的情况（2026-11-29）

- **评审最可能是 `59.57.134.82`，访问时间 2026-11-29 06:34–06:42（UTC，北京时间 14:34–14:42）。** 这个 IP 只有 `curl`（HEAD /）和 `Python-urllib` 发出的请求：打开首页、`POST /api/projects` 建项目、调用生成接口、查询项目，全部返回 200 / 201。
- **同一时间段没有任何来自浏览器的请求**（没有浏览器 UA，没有加载 `/_next/static/*.js`）。也就是说评审的浏览器工具根本没连上站点，只用脚本把接口跑通了。这和「接口可生成 2048，但浏览器入口受限」完全对得上，指向「浏览器不允许打开明文 HTTP 裸 IP」。
- 其余大量 404（`/.env`、`/.git/HEAD`、`/backup.sql`、`/boaform/...`）是**公网漏洞扫描器**，所有公网 IP 每天都会被扫，和本问题无关；都是 404，说明没有泄露任何文件。新配置里这类点文件请求直接由 nginx 返回 404，不再转给应用。
- `an upstream response is buffered to a temporary file` 是 nginx 的提示（首页 HTML 约 110KB 超过默认缓冲），不是错误；新配置调大了缓冲，这条 warn 会消失。

想自己复核：把日志存成文件后分析（直接从 `docker compose logs` 复制的带 `nginx-1  |` 前缀也可以）：

```bash
docker compose logs --no-log-prefix --since 72h nginx > ~/nginx-72h.log
bash scripts/server/nginx-visits.sh --file ~/nginx-72h.log --ip 59.57.134.82
```

**预期输出**：每行「时间 状态码 请求」，UA 是 `curl/...` 或 `Python-urllib/...`，没有 `/_next/static/` 的请求。

### 1.1 服务器一键体检

```bash
bash scripts/server/diagnose.sh
```

**预期输出**（节选，`[ OK ]` 为绿色）：

```
==> 1. Docker 与容器状态
[ OK ] app 正在运行
[ OK ] nginx 正在运行
==> 3. 端口监听（80 / 443）
[ OK ] 本机正在监听 80
[WARN] 443 没有监听（还没启用 HTTPS 时是正常的）
==> 5. 本机访问
[ OK ] GET http://127.0.0.1/ → 200
[ OK ] /api/health → {"ok":true,"db":true,"model":"deepseek-flash","mock":false}
[ OK ] 前端脚本 /_next/static/chunks/....js → 200
[ OK ] 预览依赖 /vendor/tailwindcss-browser.js → 200
[ OK ] 证书验证路径 /.well-known/acme-challenge/ 可用
==> 体检结束
[ OK ] 没有发现服务器端问题
```

结果同时保存在 `diagnose-<时间>.txt`，可以直接发给别人看（里面没有 Key）。

**不对怎么办**：每个 `[FAIL]` 后面都写了修复命令。最常见的是 `"mock":true`——说明 `.env` 里 `LLM_MOCK=1`，评审看到的只是固定样例，改成 `LLM_MOCK=0` 并 `docker compose up -d`。

### 1.2 从 nginx 日志找评审的访问记录

评审访问过的话，nginx 日志里一定有记录。先看最近 72 小时按 IP 的汇总：

```bash
bash scripts/server/nginx-visits.sh --since 72h --top 30
```

**预期输出**（示意）：

```
==> 自动化 / 脚本类访问（UA 含 Headless、bot、python、curl 等）
      42 203.0.113.50	python-requests/2.32.3
       6 203.0.113.50	Mozilla/5.0 ... HeadlessChrome/131.0.0.0 ...
==> 按 IP 汇总（最近活跃在前，前 30 个）
  IP               首次                  最后                  请求 页面   JS 建项 生成  429  4xx  5xx  UA
  203.0.113.50     29/Nov/2026:09:12:03  29/Nov/2026:09:30:41    55    2    0    3    3    0    0    0  python-requests/2.32.3
```

**怎么读这张表**（重点）：

| 看到的情况 | 含义 |
|---|---|
| 评审时间段内**找不到**对方 IP 的「页面」请求，只有 `/api/...` | 评审的浏览器**根本没连上** `http://` 站点（被 HTTPS-Only / 代理 / 工具策略拦在了浏览器里），只用脚本调了接口。→ 做第 3–5 步上 HTTPS |
| 有「页面」但「JS」是 0 | 浏览器打开了 HTML，但脚本没加载（被拦、超时或网络极慢）→ 同样上 HTTPS，并用 1.4 从海外测速 |
| 有「JS」但「建项」是 0 | 页面加载了但没点或前端报错 → 用 1.3 在自己电脑复现、看控制台 |
| 「429」不为 0 | 被限流。在 `.env` 调大 `RATE_LIMIT_IP_PER_DAY` / `RATE_LIMIT_VISITOR_PER_DAY` 后 `docker compose up -d` |
| 「4xx」很多、请求是乱码 | 有人用 `https://` 访问了 80 端口（或反过来），也说明对方期望 HTTPS |

看某个 IP 的逐条请求：

```bash
bash scripts/server/nginx-visits.sh --since 72h --ip 203.0.113.50
```

只看无头浏览器 / 某个关键字：

```bash
bash scripts/server/nginx-visits.sh --since 72h --grep HeadlessChrome
```

**不对怎么办**：

- 提示「没有访问日志」：nginx 容器重建过（日志跟着容器走），用 `docker compose ps` 看 nginx 的创建时间，只能分析之后的访问。
- 所有外部访问的 IP 都是 `172.x.x.x`：Docker 的 userland-proxy 把真实 IP 换掉了，分辨不出评审。不影响后面的修复，可以跳过本节。

### 1.3 在你自己的电脑上复现「浏览器入口受限」

用 Chrome 模拟评审的「只允许安全连接」环境：

1. 地址栏打开 `chrome://settings/security`，打开 **「始终使用安全连接」**（Always use secure connections），选「对所有网站发出警告」。
   Edge：`edge://settings/privacy` →「自动切换到更安全的连接」；Firefox：设置 → 隐私与安全 →「仅 HTTPS 模式」→ 在所有窗口启用。
2. 打开**无痕窗口**，访问 `http://118.196.109.22/`。

**预期现象（修复前）**：浏览器先尝试 `https://118.196.109.22`，失败后显示整页警告「连接不安全 / 此网站不支持安全连接」，必须手动点「继续访问」。自动化浏览器和很多 AI 浏览器工具到这里就停了——这就是「浏览器入口受限」。

3. 点「继续访问」进入站点后按 `F12` → Console（控制台）：

**预期现象**：没有红色报错。在控制台输入 `isSecureContext` 回车，显示 `false`（明文 HTTP），这是正常的，我们的代码在 `false` 时也能完整工作。

**修复后（第 4 步之后）再测**：同样设置下打开 `https://118.196.109.22/`，地址栏是锁形图标、没有任何警告，`isSecureContext` 为 `true`。

> 测完记得把「始终使用安全连接」改回原样。

### 1.4 从另一个网络（海外机房）用无头浏览器验收

评审很可能不在国内网络。用 GitHub Actions（GitHub 在美国的机器）跑一遍真实浏览器，截图 + 报告。

**前提**：本 PR 已合并到默认分支（`main`）——GitHub 只在默认分支上显示手动运行按钮。

1. 打开 `https://github.com/tanyouqing/atoms-copy/actions`，左侧选 **Remote browser check**，右侧点 **Run workflow**。
   如果 Actions 页提示未启用，点「I understand my workflows, go ahead and enable them」。
2. `urls` 填：`http://118.196.109.22`（第 4 步之后填 `http://118.196.109.22 https://118.196.109.22`，空格分隔）。
3. `full` 先不勾（只检查首页，不调用模型）；确认首页正常后再勾选跑完整六项（会真实调用模型 2 次，几分钱）。
4. 运行结束后点进本次运行：
   - **Summary** 页有报告表格；
   - 页面底部 **Artifacts → remote-check** 下载 zip，里面每一步的截图、`report.md`、下载到的 HTML。

**预期输出**（Summary 里的表格，完整模式）：

```
- 结果：7/7 通过
| 0-首页打开 | ✅ | ... secureContext=true |
| 1-生成应用（点示例 → 三个角色 → 预览） | ✅ | ...
| 2-追问修改得到 v2 | ✅ |
| 3-刷新后对话与预览恢复 | ✅ |
| 4-版本切换与恢复 | ✅ |
| 5-公开分享（另一个无 cookie 的浏览器打开） | ✅ |
| 6-下载单文件 HTML | ✅ |
```

「Network probe (curl)」这一步会打印 `connect` 和 `total` 耗时，海外访问国内服务器慢（例如首页 total > 5s）也能在这里看出来。

**也可以在任何一台装了 Node 22 的电脑上直接跑**（比如你自己的电脑）：

```bash
git clone https://github.com/tanyouqing/atoms-copy.git && cd atoms-copy
npm i --no-save playwright@1.63.0 && npx playwright install chromium
node scripts/remote-check.mjs --url https://118.196.109.22           # 快速
node scripts/remote-check.mjs --url https://118.196.109.22 --full    # 完整六项
# 报告：remote-check-output/report.md，截图在同一目录
```

---

## 第 2 步 · 在服务器上拉取最新代码

**本步做什么**：拿到新的 nginx 配置和脚本，重启 nginx（应用容器不受影响）。

```bash
git status --short
```

**预期输出**：空，或者只有 `?? diagnose-*.txt` 之类的未跟踪文件。

**如果你在服务器上改过 `docker-compose.yml` 或 `nginx/default.conf`**（例如把端口改成了 `8080:80`），`git status` 会显示 ` M docker-compose.yml`。先暂存改动，拉完再看要不要重新改：

```bash
git diff > ~/my-local-changes.patch   # 备份你的改动
git stash
```

拉代码并让 nginx 用上新配置：

```bash
git checkout main && git pull
docker compose up -d --no-deps nginx
```

> 用了 `git stash` 的话，现在 `git stash pop`；有冲突就按 `~/my-local-changes.patch` 手动把端口等改回去，注意保留新加的 `snippets`、`certbot` 两类挂载。

**验证**：

```bash
curl -s http://127.0.0.1/api/health; echo
bash scripts/server/diagnose.sh | grep -E "OK|FAIL" | head -20
```

**预期输出**：`{"ok":true,...}`；体检里出现 `[ OK ] 证书验证路径 /.well-known/acme-challenge/ 可用`，没有 `[FAIL]`。此时 `http://118.196.109.22/` 照常可以访问。

---

## 第 3 步 · 放行 80、443 端口（安全组 + 防火墙）

签证书需要 Let's Encrypt 从公网访问你的 **80** 端口（你的站点本来就能访问，所以 80 已经通了）；访问 HTTPS 需要放行 **443**。

### 3.1 云控制台安全组（脚本查不到，必须手动）

到云厂商控制台 → 云服务器实例 → **安全组** → **入方向规则**，确认有这两条（没有就添加）：

| 协议 | 端口 | 来源 | 策略 |
|---|---|---|---|
| TCP | 80 | 0.0.0.0/0 | 允许 |
| TCP | 443 | 0.0.0.0/0 | 允许 |

（阿里云叫「安全组 → 手动添加」，腾讯云叫「安全组 → 入站规则」，火山引擎叫「安全组 → 入方向规则」，华为云叫「安全组 → 入方向规则」，AWS 叫 Security Group → Inbound rules。）

### 3.2 服务器本机防火墙

```bash
bash scripts/server/diagnose.sh | sed -n '/4. 本机防火墙/,/5. 本机访问/p'
```

**预期输出**：`[ OK ] 没有启用 ufw / firewalld`，或者 `[ OK ] ufw 放行 80`、`[ OK ] ufw 放行 443`。

**不对怎么办**：按输出里的命令放行，例如：

```bash
sudo ufw allow 80/tcp && sudo ufw allow 443/tcp                                    # Ubuntu ufw
sudo firewall-cmd --permanent --add-service=http --add-service=https && sudo firewall-cmd --reload   # CentOS firewalld
```

### 3.3 确认 443 没被别的程序占用

服务器上还跑着其他容器，先确认 443 是空的：

```bash
ss -ltnp 'sport = :443'
```

**预期输出**：只有表头一行（没人占用）。如果有一行 `docker-proxy` 或 `nginx`，见文末「常见问题 · 443 被占用」。

---

## 第 4 步 · 签发免费证书并启用 HTTPS

### 4.1 选证书方案

| 方案 | 访问地址 | 证书 | 适合 |
|---|---|---|---|
| **IP 证书（默认，推荐）** | `https://118.196.109.22/` | Let's Encrypt IP 证书，约 6 天有效，自动续期 | **国内服务器首选**：不用域名，不涉及备案拦截 |
| sslip.io 域名证书 | `https://118-196-109-22.sslip.io/` | 普通域名证书，90 天，自动续期 | 海外服务器，或想要一个「像域名」的链接 |
| 两个都要 | 两个地址都可用 | 两张证书 | 不确定评审更喜欢哪种 |

**为什么国内服务器优先用 IP 证书**：sslip.io 是一个免费公共域名（`118-196-109-22.sslip.io` 自动解析到 `118.196.109.22`），但它没有 ICP 备案。国内云厂商会拦截访问未备案域名的 80/443 请求（返回「网站暂时无法访问 / 未备案」页面），证书也签不下来。IP 地址访问不受这条规则影响，所以你的 `http://IP` 一直能打开。

**怎么确认你的服务器会不会拦 sslip.io**（在**你自己的电脑**上执行，不是服务器）：

```bash
curl -sI http://118-196-109-22.sslip.io/ | head -5
```

- 输出里有 `HTTP/1.1 200 OK` 和 `set-cookie: atoms_vid=...` → 没被拦，sslip 方案可用（可以选 `--mode both`）。
- 输出是 `403`、跳转到云厂商页面、或 `Connection reset` → 被拦了，**只用 IP 证书**（默认）。

### 4.2 先用测试环境（staging）演练一遍

Let's Encrypt 正式环境有频率限制（同一证书每周最多 5 张，失败太多会被暂时封禁），所以先用 staging 走通流程。staging 证书不受浏览器信任，这是正常的。

```bash
sudo bash scripts/server/enable-https.sh --staging
# 想两种都要：sudo bash scripts/server/enable-https.sh --mode both --staging
```

**预期输出**（节选）：

```
==> 1/7 前置检查
[ OK ] 文件齐全
[ OK ] 公网 IP：118.196.109.22（sslip 域名：118-196-109-22.sslip.io）
[ OK ] 443 端口可用
==> 2/7 让 nginx 挂载证书目录并提供验证路径
[ OK ] http://127.0.0.1/.well-known/acme-challenge/ 可用
==> 3/7 准备 certbot（certbot/certbot:latest）
[ OK ] certbot 5.x.x
==> 4/7 签发证书（测试环境 staging，浏览器会提示不受信任，属正常）
...
Successfully received certificate.
[ OK ] IP 证书就绪
==> 5/7 生成 nginx/https.conf 并检查语法
nginx: configuration file /etc/nginx/nginx.conf test is successful
[ OK ] nginx/https.conf 已生成
==> 6/7 开放 443 并重启 nginx
[ OK ] .env 已写入 COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml（以后照常 docker compose up -d --build）
==> 7/7 验证
[ OK ] https://118.196.109.22/api/health → 200
[ OK ] http://118.196.109.22/api/health → 200
[WARN] 这是 staging 测试证书。流程没问题的话，去掉 --staging 再执行一次拿正式证书
```

脚本是安全的：任何一步失败都会停下并说明原因；nginx 配置检查不通过时不会替换配置，站点保持原样。

**不对怎么办**：看文末「常见问题」，最常见的是 4/7 签发失败（安全组 80 没放行 / 国内拉 Docker Hub 镜像慢）。

### 4.3 正式签发

```bash
sudo bash scripts/server/enable-https.sh
# 或：sudo bash scripts/server/enable-https.sh --mode both
# 可选：加 --email 你的邮箱，证书快过期时 Let's Encrypt 会发提醒
```

脚本会自动替换掉 staging 测试证书，最后安装自动续期定时任务。

**预期输出**（结尾）：

```
==> 7/7 验证
[ OK ] https://118.196.109.22/api/health → 200
[ OK ] http://118.196.109.22/api/health → 200
[ OK ] 已安装自动续期定时任务：
    17 3,15 * * * cd /root/atoms-copy && PATH=... bash scripts/server/renew-certs.sh >> /root/atoms-copy/certbot/renew.log 2>&1

[ OK ] HTTPS 已启用
    https://118.196.109.22/
```

**这一步改了什么**（方便你心里有数，也方便回滚）：

- `certbot/`：证书和验证文件（已在 `.gitignore`，不会被提交）。
- `nginx/https.conf`：由 `nginx/https.conf.template` 生成的 443 配置。
- `.env` 末尾多了一行 `COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml`：以后执行 `docker compose up -d --build` 会自动带上 443 配置，不用改你的发布命令。
- root 的 crontab 多了一条续期任务。

---

## 第 5 步 · 从外网验证 HTTPS

在**你自己的电脑**上执行（不要在服务器上测，服务器访问自己不代表外网能通）：

```bash
curl -sI https://118.196.109.22/ | head -3
curl -s https://118.196.109.22/api/health; echo
echo | openssl s_client -connect 118.196.109.22:443 2>/dev/null | openssl x509 -noout -issuer -subject -enddate -ext subjectAltName
```

**预期输出**：

```
HTTP/2 200
...
{"ok":true,"db":true,"model":"deepseek-flash","mock":false}
issuer=C = US, O = Let's Encrypt, CN = ...        ← 不能带 (STAGING)
subject=...
notAfter=Dec  6 ... 2026 GMT                       ← IP 证书约 6 天后到期，正常
X509v3 Subject Alternative Name:
    IP Address:118.196.109.22
```

然后：

1. **浏览器**：无痕窗口打开 `https://118.196.109.22/`，地址栏是锁形图标；按 1.3 打开「始终使用安全连接」再试一次，不应有任何警告。走一遍：点示例生成 → 追问「把主色改成绿色」→ 刷新 → 分享开关 → 用手机打开分享链接 → 下载 HTML。
2. **GitHub Actions**：按 1.4 运行 Remote browser check，`urls` 填 `https://118.196.109.22 http://118.196.109.22`，勾选 `full`。预期两个地址都是 `7/7 通过`。
3. **分享链接**：分享弹窗里生成的链接会跟随当前访问的协议，用 `https://` 打开站点时分享出去的就是 `https://...`。

**不对怎么办**：

- `curl` 卡住后 `Connection timed out`：安全组 443 没放行（回到 3.1）。
- `Connection refused`：服务器上 `docker compose ps`，看 nginx 的 PORTS 是否有 `0.0.0.0:443->443/tcp`；没有就 `docker compose up -d --no-deps nginx`。
- 浏览器提示证书无效 / `(STAGING)`：4.3 正式签发没执行或失败了，重新执行 4.3。

---

## 第 6 步 · 确认自动续期

IP 证书只有约 6 天有效期，**必须**确认续期能自动跑。

```bash
crontab -l | grep renew-certs
sudo bash scripts/server/renew-certs.sh --dry-run
```

**预期输出**：

```
17 3,15 * * * cd /root/atoms-copy && PATH=... bash scripts/server/renew-certs.sh >> ...
...
Congratulations, all simulated renewals succeeded:
  /etc/letsencrypt/live/atoms-ip/fullchain.pem (success)
[ OK ] nginx 已重新加载
[INFO] atoms-ip 到期：Dec  6 ... 2026 GMT
```

定时任务每天 03:17 和 15:17（服务器时区）执行一次，证书剩余不到 3 天时才会真正换新（大约每 3 天换一次），换完自动让 nginx 重新加载。续期日志：`certbot/renew.log`。

**之后随时检查**：

```bash
tail -20 certbot/renew.log
bash scripts/server/diagnose.sh | sed -n '/6. HTTPS/,/7. 近/p'
```

预期 `[ OK ] 证书 24 小时内不会过期`、`[ OK ] 已安装自动续期定时任务`。

**不对怎么办**：`crontab: command not found` → `apt install -y cron`（CentOS：`yum install -y cronie && systemctl enable --now crond`），然后 `sudo bash scripts/server/install-renew-cron.sh`。

> 就算续期失败、证书过期，`http://118.196.109.22/` 也不受影响，只是 HTTPS 会报证书过期。

---

## 第 7 步 · 更新对外链接并通知评审

1. 把 README 第 8 行的在线链接改成 `https://118.196.109.22/`（保留 http 作为备用也可以）：
   ```
   - 在线链接：`https://118.196.109.22/`（备用：`http://118.196.109.22/`）
   ```
2. 测评文档、提交说明里的链接同步换成 `https://`。
3. 给评审的回复可以参考：

   > 您好，感谢反馈。排查后判断是浏览器对明文 HTTP / 裸 IP 地址的安全限制导致入口被拦（接口可用说明服务本身正常）。现已为站点启用受信任的 HTTPS 证书，请改用 **https://118.196.109.22/** 访问，原 http 地址也仍可用。我在海外网络用无头浏览器复验了六项核心行为（生成、追问修改、刷新恢复、版本切换、公开分享、下载），全部通过，截图与报告见：<附 GitHub Actions 运行链接>。

---

## 常见问题

**签发失败：`Timeout during connect` / `Connection refused` / `Fetching http://118.196.109.22/.well-known/acme-challenge/...`**
Let's Encrypt 从公网访问不到你的 80 端口。检查安全组 80（3.1）；在自己电脑上 `curl -I http://118.196.109.22/.well-known/acme-challenge/x` 应该返回 `404`（不是超时）。

**签发失败：`unauthorized` / `Invalid response ... 404`**
验证文件路径没生效：`docker compose up -d --no-deps nginx` 后重新执行；`bash scripts/server/diagnose.sh` 应显示「证书验证路径可用」。

**签发失败：`too many certificates` / `too many failed authorizations`**
触发了正式环境频率限制。等一小时（失败次数限制）或一周（同证书 5 张限制）。之后调试一律先加 `--staging`。

**`certbot 镜像无法运行` / 拉镜像很慢（国内服务器）**
Docker Hub 访问慢。给 Docker 配镜像加速（`/etc/docker/daemon.json` 的 `registry-mirrors`，用你云厂商提供的加速地址），`systemctl restart docker` 后重试；或指定镜像：`sudo CERTBOT_IMAGE=<加速地址>/certbot/certbot:latest bash scripts/server/enable-https.sh`。

**`IP 证书需要 certbot ≥ 5.4`**
本地缓存了旧镜像：`docker pull certbot/certbot:latest` 后重试。

**443 被占用（`443 端口已被本机其他程序占用`）**
服务器上的其他服务已经占了 443。两种办法：
- 让那个服务（通常是另一个 nginx / caddy）把本站反向代理过去：在它的配置里加一个 `server`，证书用 `certbot/conf/live/atoms-ip/`，`proxy_pass http://127.0.0.1:80;`；
- 或把本站 HTTPS 换到其他端口：编辑 `docker-compose.https.yml`，把 `"443:443"` 改成 `"8443:443"`，`docker compose up -d --no-deps nginx`，访问 `https://118.196.109.22:8443/`（安全组放行 8443）。注意部分公司网络不允许非标准端口，能用 443 尽量用 443。

**外部访问在日志里全是 `172.x.x.x`**
Docker 的 userland-proxy 替换了来源 IP。只影响日志分析和按 IP 限流（所有人共用一个 IP 计数）。可在 `/etc/docker/daemon.json` 加 `"userland-proxy": false` 后 `systemctl restart docker`（会重启所有容器，选空闲时段）。

**想撤销 HTTPS，回到原样**

```bash
sed -i '/^COMPOSE_FILE=/d; /enable-https.sh 写入/d' .env
docker compose up -d --no-deps nginx
sudo bash scripts/server/install-renew-cron.sh --remove
# 证书文件可留着；彻底删除：sudo rm -rf certbot nginx/https.conf
```

验证：`docker compose ps` 中 nginx 只剩 `0.0.0.0:80->80/tcp`，`http://118.196.109.22/` 正常。

**以后发布新版本还要做什么吗？**
不用。照常 `git pull && docker compose up -d --build`，`.env` 里的 `COMPOSE_FILE` 会自动带上 HTTPS 配置，证书由定时任务续期。

---

## 附：本次新增 / 修改的文件

| 文件 | 作用 |
|---|---|
| `scripts/server/diagnose.sh` | 服务器体检（容器、端口、防火墙、本机访问、证书、访问概况），只读 |
| `scripts/server/nginx-visits.sh` | 分析 nginx 日志，按 IP 判断访问卡在哪一步，只读 |
| `scripts/server/enable-https.sh` | 签发证书、生成 443 配置、启用 HTTPS，可重复执行 |
| `scripts/server/renew-certs.sh` / `install-renew-cron.sh` | 续期并重载 nginx / 安装定时任务 |
| `scripts/remote-check.mjs` + `.github/workflows/remote-check.yml` | 真实浏览器线上验收（六项核心行为 + 截图） |
| `nginx/snippets/app-locations.conf` | 80 / 443 共用的代理规则（新增证书验证路径、点文件直接 404、调大首页缓冲） |
| `nginx/https.conf.template` / `docker-compose.https.yml` | HTTPS 配置模板 / 叠加的 443 端口与挂载 |
| `src/lib/sse.ts` | SSE 开头 2KB 填充，防代理缓冲 |
| `src/components/common/BrowserNotice.tsx` | 禁用 Cookie 时给出提示 |
