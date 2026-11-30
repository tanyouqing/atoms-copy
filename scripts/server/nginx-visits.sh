#!/usr/bin/env bash
# 从 nginx 容器日志里找评审（或任何人）的访问记录，按 IP 汇总，判断「卡在哪一步」。只读。
# 用法（在仓库根目录）：
#   bash scripts/server/nginx-visits.sh                       # 近 48 小时，按 IP 汇总
#   bash scripts/server/nginx-visits.sh --since 72h --top 30  # 时间范围 / 显示多少个 IP
#   bash scripts/server/nginx-visits.sh --ip 1.2.3.4          # 某个 IP 的逐条请求
#   bash scripts/server/nginx-visits.sh --grep HeadlessChrome # 只看 UA 或请求里含关键字的
#   bash scripts/server/nginx-visits.sh --file access.log     # 分析导出的日志文件
set -uo pipefail
source "$(dirname "$0")/lib.sh"
cd "$REPO_ROOT" || exit 1

SINCE="48h"; TOP=20; FILTER_IP=""; GREP=""; FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --since) SINCE="$2"; shift 2 ;;
    --top) TOP="$2"; shift 2 ;;
    --ip) FILTER_IP="$2"; shift 2 ;;
    --grep) GREP="$2"; shift 2 ;;
    --file) FILE="$2"; shift 2 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
if [ -n "$FILE" ]; then
  # 兼容直接从 docker compose logs 复制出来的「nginx-1  | 」前缀
  sed -E 's/^[A-Za-z0-9_.-]+ +\| //' "$FILE" > "$TMP"
else
  # nginx 官方镜像把访问日志写到 stdout，docker 会一直保留到容器被重建
  compose logs --no-log-prefix --since "$SINCE" nginx 2>/dev/null > "$TMP" || true
fi
# 只保留访问日志行（以 IP 开头，含 "METHOD path HTTP/x"）
grep -E '^[0-9a-fA-F.:]+ - .*\] "[A-Z]+ ' "$TMP" > "$TMP.acc" 2>/dev/null; mv "$TMP.acc" "$TMP"
[ -n "$GREP" ] && { grep -F -- "$GREP" "$TMP" > "$TMP.g"; mv "$TMP.g" "$TMP"; }
[ -n "$FILTER_IP" ] && { awk -v ip="$FILTER_IP" '$1==ip' "$TMP" > "$TMP.i"; mv "$TMP.i" "$TMP"; }

TOTAL="$(wc -l < "$TMP" | tr -d ' ')"
if [ "$TOTAL" = 0 ]; then
  warn "这个范围内没有访问日志（--since $SINCE）。容器重建过的话旧日志会丢，试试更短的范围或检查 docker compose ps 里 nginx 的启动时间。"
  exit 0
fi
info "共 $TOTAL 条请求（--since $SINCE${FILTER_IP:+，IP=$FILTER_IP}${GREP:+，关键字=$GREP}）"

if [ -n "$FILTER_IP" ]; then
  step "$FILTER_IP 的逐条请求（时间 / 状态码 / 请求 / UA）"
  awk -F'"' '{ split($1, a, "[][]"); split($3, s, " "); printf "%s  %s  %s\n", a[2], s[1], $2 }' "$TMP" | head -300
  echo; info "UA：$(awk -F'"' 'NR==1{print $6}' "$TMP")"
  exit 0
fi

step "状态码分布"
awk -F'"' '{ split($3, s, " "); c[s[1]]++ } END { for (k in c) printf "  %s  %d\n", k, c[k] }' "$TMP" | sort

step "自动化 / 脚本类访问（UA 含 Headless、bot、python、curl 等）"
grep -iE 'headless|playwright|puppeteer|selenium|python|curl|wget|go-http|axios|node-fetch|bot|spider|crawl|preview|scanner' "$TMP" \
  | awk -F'"' '{ split($1, a, " "); print a[1] "\t" $6 }' | sort | uniq -c | sort -rn | head -20 | sed 's/^/  /'

step "按 IP 汇总（最近活跃在前，前 $TOP 个）"
cat <<'EOF'
  列说明：页面=打开 / 、/p/、/share/ 的次数；JS=加载 /_next/static/*.js 的次数；
  建项目=POST /api/projects；生成=POST /api/projects/*/generate；4xx/5xx=出错次数。
  判断：有页面无 JS → 浏览器没加载脚本（被拦 / 超时）；有 JS 无建项目 → 没点或前端报错；
        有 429 → 被限流；有 400 且请求是乱码 → 用 https 访问了 80 端口或反过来。
EOF
awk -F'"' -v top="$TOP" '
{
  split($1, a, " "); ip = a[1]
  split($1, t, "[][]"); ts = t[2]
  split($2, r, " "); m = r[1]; path = r[2]
  split($3, s, " "); st = s[1]
  ua = $6
  if (!(ip in first)) { first[ip] = ts; order[++n] = ip }
  last[ip] = ts; uas[ip] = ua; tot[ip]++
  if (m == "GET" && (path == "/" || path ~ /^\/(\?|p\/|share\/)/)) pages[ip]++
  if (path ~ /^\/_next\/static\/.*\.js/) js[ip]++
  if (m == "POST" && path ~ /^\/api\/projects\/?(\?|$)/) proj[ip]++
  if (m == "POST" && path ~ /\/generate/) gen[ip]++
  if (st == 429) rl[ip]++
  if (st ~ /^4/ && st != 429) e4[ip]++
  if (st ~ /^5/) e5[ip]++
}
END {
  printf "  %-16s %-21s %-21s %5s %4s %4s %4s %4s %4s %4s %4s  %s\n", "IP", "首次", "最后", "请求", "页面", "JS", "建项", "生成", "429", "4xx", "5xx", "UA"
  shown = 0
  for (i = n; i >= 1 && shown < top; i--) {
    ip = order[i]; shown++
    u = uas[ip]; if (length(u) > 60) u = substr(u, 1, 60) "…"
    printf "  %-16s %-21s %-21s %5d %4d %4d %4d %4d %4d %4d %4d  %s\n", ip, substr(first[ip],1,20), substr(last[ip],1,20), tot[ip], pages[ip], js[ip], proj[ip], gen[ip], rl[ip], e4[ip], e5[ip], u
  }
}' "$TMP"

if awk '{print $1}' "$TMP" | sort -u | grep -Eq '^172\.(1[6-9]|2[0-9]|3[01])\.'; then
  warn "出现 172.16–31.x 的来源 IP：在服务器上自己 curl 的请求会显示成这样，可以忽略；如果外部浏览器的访问也全是 172.x，说明 Docker 的 userland-proxy 吞掉了真实 IP（见教程常见问题）。"
fi
echo
info "看某个 IP 的完整请求：bash scripts/server/nginx-visits.sh --since $SINCE --ip <IP>"
