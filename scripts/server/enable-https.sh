#!/usr/bin/env bash
# 一键启用 HTTPS（Let's Encrypt 免费证书 + nginx 443），可重复执行。需要 root（或 sudo）。
#
# 用法（在仓库根目录）：
#   sudo bash scripts/server/enable-https.sh --staging        # 先用测试环境走一遍（证书不受信任，不占正式额度）
#   sudo bash scripts/server/enable-https.sh                  # 正式签发：IP 证书，访问 https://<IP>
#   sudo bash scripts/server/enable-https.sh --mode sslip     # 只签 <ip-用横线>.sslip.io 域名证书
#   sudo bash scripts/server/enable-https.sh --mode both      # 两张都签：https://<IP> 和 https://<ip>.sslip.io
#   可选：--ip 1.2.3.4（不自动探测）  --email you@example.com（证书到期提醒邮箱）
#
# 两种证书的区别见 docs/16-browser-access-https.md 第 4 步。国内服务器优先用默认的 IP 证书。
set -euo pipefail
source "$(dirname "$0")/lib.sh"
cd "$REPO_ROOT"

MODE="ip"; IP="${PUBLIC_IP:-}"; EMAIL=""; STAGING=0
CERTBOT_IMAGE="${CERTBOT_IMAGE:-certbot/certbot:latest}"
while [ $# -gt 0 ]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --ip) IP="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --staging) STAGING=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "未知参数：$1（看帮助：--help）" ;;
  esac
done
case "$MODE" in ip|sslip|both) ;; *) die "--mode 只能是 ip / sslip / both" ;; esac

step "1/7 前置检查"
[ "$(id -u)" -eq 0 ] || die "请用 root 或 sudo 运行（证书文件归 root 所有）"
have docker || die "没装 docker"
have curl || die "没装 curl：apt install -y curl"
have openssl || die "没装 openssl：apt install -y openssl"
for f in nginx/https.conf.template nginx/snippets/app-locations.conf docker-compose.https.yml; do
  [ -f "$f" ] || die "缺少 $f：先 git pull 拉最新代码"
done
grep -q "snippets/app-locations.conf" nginx/default.conf || die "nginx/default.conf 还是旧版本：先 git pull（本地改过的话见教程第 2 步）"
grep -q "/var/www/certbot" docker-compose.yml || die "docker-compose.yml 还是旧版本：先 git pull（本地改过的话见教程第 2 步）"
[ -f .env ] || die "找不到 .env"
ok "文件齐全"

[ -z "$IP" ] && IP="$(detect_public_ip || true)"
[[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "探测不到公网 IPv4，请加 --ip <服务器公网 IP>"
HOST="$(sslip_host "$IP")"
ok "公网 IP：$IP（sslip 域名：$HOST）"

NGINX_CID="$(compose ps -q nginx 2>/dev/null || true)"
if port_listening 443 && ! docker port "$NGINX_CID" 443 >/dev/null 2>&1; then
  die "443 端口已被本机其他程序占用（不是本项目的 nginx）：ss -ltnp 'sport = :443' 查是谁，见教程「常见问题」"
fi
ok "443 端口可用"

step "2/7 让 nginx 挂载证书目录并提供验证路径"
mkdir -p certbot/www/.well-known/acme-challenge certbot/conf
# 还没生成 https.conf 时不能叠加 https 配置（docker 会把不存在的挂载源建成目录，nginx 起不来）
[ -d nginx/https.conf ] && rmdir nginx/https.conf 2>/dev/null
if [ -f nginx/https.conf ]; then compose up -d --no-deps nginx
else COMPOSE_FILE="$(printf '%s' "${COMPOSE_FILE:-docker-compose.yml}" | tr ':' '\n' | grep -v 'docker-compose.https.yml' | paste -sd:)" compose up -d --no-deps nginx
fi
sleep 2
probe="probe-$RANDOM$RANDOM"
echo "$probe" > "certbot/www/.well-known/acme-challenge/$probe"
got="$(curl --noproxy "*" -s --max-time 10 "http://127.0.0.1/.well-known/acme-challenge/$probe" || true)"
rm -f "certbot/www/.well-known/acme-challenge/$probe"
[ "$got" = "$probe" ] || die "本机访问验证文件失败（拿到：${got:0:80}）。检查 docker compose logs nginx"
ok "http://127.0.0.1/.well-known/acme-challenge/ 可用"
got="$(curl --noproxy "*" -s --max-time 10 "http://$IP/.well-known/acme-challenge/none" -o /dev/null -w '%{http_code}' || true)"
info "通过公网 IP 自测：$got（404 = 通；000 可能是云不支持回环，不一定有问题）"

step "3/7 准备 certbot（$CERTBOT_IMAGE）"
docker pull -q "$CERTBOT_IMAGE" 2>/dev/null >/dev/null || warn "拉取镜像失败，尝试使用本地已有镜像"
ver="$(docker run --rm "$CERTBOT_IMAGE" --version 2>&1 | grep -Eo '[0-9]+\.[0-9]+(\.[0-9]+)?' | head -1)"
[ -n "$ver" ] || die "certbot 镜像无法运行。国内拉 Docker Hub 慢的话，先配置镜像加速，或设置 CERTBOT_IMAGE=<加速地址>/certbot/certbot:latest"
ok "certbot $ver"
if [ "$MODE" != sslip ]; then
  major="${ver%%.*}"; rest="${ver#*.}"; minor="${rest%%.*}"
  if [ "$major" -lt 5 ] || { [ "$major" -eq 5 ] && [ "$minor" -lt 4 ]; }; then
    die "IP 证书需要 certbot ≥ 5.4（当前 $ver）。换新镜像：CERTBOT_IMAGE=certbot/certbot:latest，或改用 --mode sslip"
  fi
fi

certbot() {
  docker run --rm \
    -v "$REPO_ROOT/certbot/conf:/etc/letsencrypt" \
    -v "$REPO_ROOT/certbot/www:/var/www/certbot" \
    "$CERTBOT_IMAGE" "$@"
}
COMMON=(certonly --webroot -w /var/www/certbot --non-interactive --agree-tos --keep-until-expiring)
if [ -n "$EMAIL" ]; then COMMON+=(-m "$EMAIL"); else COMMON+=(--register-unsafely-without-email); fi
[ "$STAGING" -eq 1 ] && COMMON+=(--staging)

step "4/7 签发证书$([ "$STAGING" -eq 1 ] && echo '（测试环境 staging，浏览器会提示不受信任，属正常）')"
CERTS=()
# 以前用 --staging 签过同名证书的话，正式签发时强制替换（否则 certbot 认为「还没到期」直接跳过）
extra_for() {
  local pem="certbot/conf/live/$1/cert.pem"
  if [ "$STAGING" -eq 0 ] && [ -f "$pem" ] && openssl x509 -noout -issuer -in "$pem" 2>/dev/null | grep -qi staging; then
    echo "--force-renewal"
  fi
}
if [ "$MODE" = ip ] || [ "$MODE" = both ]; then
  info "签发 IP 证书（有效期约 6 天，自动续期）……"
  certbot "${COMMON[@]}" $(extra_for atoms-ip) --cert-name atoms-ip --preferred-profile shortlived --ip-address "$IP"
  # IP 证书只有 6 天，certbot 默认「到期前 30 天续期」会导致每次定时任务都重签，这里改成到期前 3 天
  rc="certbot/conf/renewal/atoms-ip.conf"
  if [ -f "$rc" ] && ! grep -q '^renew_before_expiry' "$rc"; then sed -i '1a renew_before_expiry = 3 days' "$rc"; fi
  [ -f certbot/conf/live/atoms-ip/fullchain.pem ] || die "certbot 没有生成 IP 证书，见上方 certbot 输出（常见原因见教程「常见问题」）"
  CERTS+=("atoms-ip")
  ok "IP 证书就绪"
fi
if [ "$MODE" = sslip ] || [ "$MODE" = both ]; then
  info "签发 $HOST 证书（有效期 90 天，自动续期）……"
  certbot "${COMMON[@]}" $(extra_for atoms-sslip) --cert-name atoms-sslip -d "$HOST"
  [ -f certbot/conf/live/atoms-sslip/fullchain.pem ] || die "certbot 没有生成 $HOST 证书，见上方 certbot 输出"
  CERTS+=("atoms-sslip")
  ok "$HOST 证书就绪"
fi

step "5/7 生成 nginx/https.conf 并检查语法"
: > nginx/https.conf.new
for c in "${CERTS[@]}"; do
  if [ "$c" = atoms-ip ] || [ "$MODE" = sslip ]; then def="default_server"; else def=""; fi
  if [ "$c" = atoms-ip ]; then name="_ $IP"; else name="$HOST"; fi
  sed -e "s|__CERT_NAME__|$c|g" -e "s|__SERVER_NAME__|$name|g" -e "s|__DEFAULT__|$def|g" nginx/https.conf.template >> nginx/https.conf.new
done
docker run --rm --add-host app:127.0.0.1 \
  -v "$REPO_ROOT/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro" \
  -v "$REPO_ROOT/nginx/https.conf.new:/etc/nginx/conf.d/https.conf:ro" \
  -v "$REPO_ROOT/nginx/snippets:/etc/nginx/snippets:ro" \
  -v "$REPO_ROOT/certbot/conf:/etc/letsencrypt:ro" \
  -v "$REPO_ROOT/certbot/www:/var/www/certbot:ro" \
  --entrypoint nginx nginx:1.27-alpine -t || { rm -f nginx/https.conf.new; die "nginx 配置检查没通过，站点保持原样未改动"; }
cat nginx/https.conf.new > nginx/https.conf && rm -f nginx/https.conf.new  # 覆盖内容而不是换文件：单文件挂载跟随 inode，换文件 nginx 看不到
ok "nginx/https.conf 已生成"

step "6/7 开放 443 并重启 nginx"
want="COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml"
if grep -q '^COMPOSE_FILE=' .env; then sed -i "s|^COMPOSE_FILE=.*|$want|" .env; else printf '\n# HTTPS：docker compose 自动叠加 docker-compose.https.yml（enable-https.sh 写入）\n%s\n' "$want" >> .env; fi
ok ".env 已写入 $want（以后照常 docker compose up -d --build）"
compose up -d --no-deps nginx
sleep 2
compose exec -T nginx nginx -s reload >/dev/null 2>&1 || true

step "7/7 验证"
FAIL=0
check() { # check <url> <connect-to> <额外 curl 参数>
  local url="$1" to="$2"; shift 2
  local code="" i
  # nginx 刚换证书 / 刚重启时可能还没就绪，最多重试 5 次
  for i in 1 2 3 4 5; do
    code="$(curl --noproxy "*" -s -o /dev/null -w '%{http_code}' --max-time 15 --connect-to "$to" "$@" "$url" || true)"
    [ "$code" = 200 ] && break
    sleep 2
  done
  if [ "$code" = 200 ]; then ok "$url → 200"; else err "$url → $code（详细原因：curl -v --noproxy '*' --connect-to $to $url）"; FAIL=1; fi
}
VERIFY=(); [ "$STAGING" -eq 1 ] && VERIFY=(-k)
for c in "${CERTS[@]}"; do
  if [ "$c" = atoms-ip ]; then check "https://$IP/api/health" "$IP:443:127.0.0.1:443" "${VERIFY[@]}"
  else check "https://$HOST/api/health" "$HOST:443:127.0.0.1:443" "${VERIFY[@]}"; fi
done
check "http://$IP/api/health" "$IP:80:127.0.0.1:80"

if [ "$STAGING" -eq 1 ]; then
  warn "这是 staging 测试证书。流程没问题的话，去掉 --staging 再执行一次拿正式证书："
  echo "    sudo bash scripts/server/enable-https.sh --mode $MODE${EMAIL:+ --email $EMAIL}"
  echo "  （正式签发时脚本会自动替换掉这张测试证书）"
  exit $FAIL
fi

bash "$(dirname "$0")/install-renew-cron.sh"

echo
[ "$FAIL" -eq 0 ] && ok "HTTPS 已启用" || err "部分检查失败，见上方"
for c in "${CERTS[@]}"; do
  [ "$c" = atoms-ip ] && echo "    https://$IP/" || echo "    https://$HOST/"
done
echo "  下一步：在云控制台安全组放行 443（教程第 3 步），然后从外网验证（教程第 5 步）。"
exit $FAIL
