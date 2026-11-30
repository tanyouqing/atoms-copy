#!/usr/bin/env bash
# 服务器端一键体检：容器、端口、防火墙、本机访问、HTTPS 证书、近 24 小时访问概况。
# 只读，不改任何东西。用法（在仓库根目录）：
#   bash scripts/server/diagnose.sh               # 结果同时保存到 diagnose-<时间>.txt
#   bash scripts/server/diagnose.sh --ip 1.2.3.4  # 手动指定公网 IP
set -uo pipefail
source "$(dirname "$0")/lib.sh"
cd "$REPO_ROOT" || exit 1

IP="${PUBLIC_IP:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --ip) IP="$2"; shift 2 ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

OUT="diagnose-$(date +%Y%m%d-%H%M%S).txt"
exec > >(tee "$OUT") 2>&1
PROBLEMS=0
bad() { err "$*"; PROBLEMS=$((PROBLEMS + 1)); }

step "1. Docker 与容器状态"
have docker || die "没装 docker"
compose ps || bad "docker compose ps 失败（是不是不在仓库根目录？）"
for svc in app nginx; do
  if [ -n "$(compose ps -q --status running "$svc" 2>/dev/null)" ]; then ok "$svc 正在运行"; else bad "$svc 没有运行：docker compose up -d"; fi
done
info "当前 git 版本：$(git log -1 --format='%h %s' 2>/dev/null || echo '不是 git 仓库')"

step "2. 公网 IP 与 sslip.io 域名解析"
[ -z "$IP" ] && IP="$(detect_public_ip || true)"
if [ -n "$IP" ]; then ok "公网 IP：$IP"; else bad "探测不到公网 IP，请用 --ip 指定"; fi
if [ -n "$IP" ]; then
  HOST="$(sslip_host "$IP")"
  RESOLVED="$(getent ahostsv4 "$HOST" 2>/dev/null | awk 'NR==1{print $1}')"
  if [ "$RESOLVED" = "$IP" ]; then ok "$HOST 解析到 $RESOLVED"; else warn "$HOST 解析结果：${RESOLVED:-无}（服务器 DNS 可能拦了 sslip.io，不影响外部访问）"; fi
fi

step "3. 端口监听（80 / 443）"
for p in 80 443; do
  if port_listening "$p"; then ok "本机正在监听 $p"; else
    [ "$p" = 80 ] && bad "80 没有监听：nginx 容器没起来或端口映射被改了" || warn "443 没有监听（还没启用 HTTPS 时是正常的）"
  fi
done
docker ps --format '{{.Names}}\t{{.Ports}}' 2>/dev/null | grep -E ':(80|443)->' | sed 's/^/    /'

step "4. 本机防火墙"
if have ufw && ufw status 2>/dev/null | grep -q "Status: active"; then
  info "ufw 已启用："; ufw status | sed 's/^/    /'
  for p in 80 443; do ufw status | grep -Eq "^$p(/tcp)?\s+ALLOW" && ok "ufw 放行 $p" || warn "ufw 没放行 $p：sudo ufw allow $p/tcp"; done
elif have firewall-cmd && firewall-cmd --state >/dev/null 2>&1; then
  info "firewalld 已启用：服务 $(firewall-cmd --list-services 2>/dev/null) / 端口 $(firewall-cmd --list-ports 2>/dev/null)"
  for pair in 80:http 443:https; do
    p="${pair%%:*}"; svc="${pair##*:}"
    if firewall-cmd --list-services | grep -qw "$svc" || firewall-cmd --list-ports | grep -q "$p/tcp"; then ok "firewalld 放行 $p"
    else warn "firewalld 没放行 $p：sudo firewall-cmd --permanent --add-service=$svc && sudo firewall-cmd --reload"; fi
  done
else
  ok "没有启用 ufw / firewalld（Docker 映射的端口不受影响）"
fi
warn "云厂商控制台的「安全组」这里查不到，请按教程第 3 步到控制台确认 80、443 入方向放行 0.0.0.0/0"

step "5. 本机访问"
code="$(curl --noproxy "*" -s -o /tmp/atoms-home.html -w '%{http_code}' --max-time 10 http://127.0.0.1/)"
[ "$code" = 200 ] && ok "GET http://127.0.0.1/ → 200" || bad "GET http://127.0.0.1/ → $code"
health="$(curl --noproxy "*" -s --max-time 10 http://127.0.0.1/api/health)"
echo "$health" | grep -q '"ok":true' && ok "/api/health → $health" || bad "/api/health 异常：$health"
echo "$health" | grep -q '"mock":true' && warn "当前是 LLM_MOCK=1（模拟模式），评审看到的是固定样例"
js="$(grep -Eo '/_next/static/[^"]+\.js' /tmp/atoms-home.html 2>/dev/null | head -1)"
if [ -n "$js" ]; then
  jcode="$(curl --noproxy "*" -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1$js")"
  [ "$jcode" = 200 ] && ok "前端脚本 $js → 200" || bad "前端脚本 $js → $jcode（页面能打开但点不动）"
else
  bad "首页 HTML 里找不到 /_next/static/*.js"
fi
vcode="$(curl --noproxy "*" -s -o /dev/null -w '%{http_code}' --max-time 10 http://127.0.0.1/vendor/tailwindcss-browser.js)"
[ "$vcode" = 200 ] && ok "预览依赖 /vendor/tailwindcss-browser.js → 200" || bad "/vendor/tailwindcss-browser.js → $vcode（预览会没有样式）"
info "首页响应头："
curl --noproxy "*" -s -D - -o /dev/null --max-time 10 http://127.0.0.1/ | grep -iE '^(content-security-policy|x-frame-options|strict-transport|set-cookie|location):' | sed 's/^/    /' || true
mkdir -p certbot/www/.well-known/acme-challenge 2>/dev/null && echo atoms-probe > certbot/www/.well-known/acme-challenge/atoms-probe 2>/dev/null
acode="$(curl --noproxy "*" -s --max-time 10 http://127.0.0.1/.well-known/acme-challenge/atoms-probe)"
rm -f certbot/www/.well-known/acme-challenge/atoms-probe 2>/dev/null
[ "$acode" = atoms-probe ] && ok "证书验证路径 /.well-known/acme-challenge/ 可用" || warn "证书验证路径不可用（还没 git pull 新配置并 docker compose up -d 时正常）"

if [ -n "$IP" ]; then
  pcode="$(curl --noproxy "*" -s -o /dev/null -w '%{http_code}' --max-time 10 "http://$IP/api/health")"
  info "通过公网 IP 访问自己：http://$IP/api/health → $pcode（部分云不支持回环访问，000 不一定是问题，以外部检查为准）"
fi

step "6. HTTPS"
if [ -f nginx/https.conf ]; then
  ok "nginx/https.conf 已生成"
  for d in certbot/conf/live/*/; do
    [ -f "$d/fullchain.pem" ] || continue
    end="$(openssl x509 -enddate -noout -in "$d/fullchain.pem" 2>/dev/null | cut -d= -f2)"
    san="$(openssl x509 -noout -ext subjectAltName -in "$d/fullchain.pem" 2>/dev/null | tail -1 | xargs)"
    info "证书 $(basename "$d")：$san，到期 $end"
    openssl x509 -checkend 86400 -noout -in "$d/fullchain.pem" >/dev/null && ok "证书 24 小时内不会过期" || bad "证书 24 小时内过期：bash scripts/server/renew-certs.sh"
  done
  hcode="$(curl --noproxy "*" -sk -o /dev/null -w '%{http_code}' --max-time 10 https://127.0.0.1/api/health)"
  [ "$hcode" = 200 ] && ok "https://127.0.0.1/api/health → 200" || bad "https://127.0.0.1/api/health → $hcode"
  crontab -l 2>/dev/null | grep -q renew-certs.sh && ok "已安装自动续期定时任务" || bad "没有自动续期定时任务：bash scripts/server/install-renew-cron.sh"
else
  warn "还没启用 HTTPS（按教程第 4 步执行 enable-https.sh）"
fi

step "7. 近 24 小时访问概况（详细用 nginx-visits.sh）"
bash "$(dirname "$0")/nginx-visits.sh" --since 24h --top 10 || true

step "体检结束"
if [ "$PROBLEMS" -eq 0 ]; then ok "没有发现服务器端问题"; else err "发现 $PROBLEMS 个问题，见上面的 [FAIL]"; fi
info "完整结果已保存到 $REPO_ROOT/$OUT"
