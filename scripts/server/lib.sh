# shellcheck shell=bash
# scripts/server/*.sh 共用的小工具。只被 source，不单独执行。

if [ -t 1 ]; then
  C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'; C_DIM=$'\033[2m'; C_B=$'\033[1m'; C_0=$'\033[0m'
else
  C_OK=""; C_WARN=""; C_ERR=""; C_DIM=""; C_B=""; C_0=""
fi

ok()   { printf '%s[ OK ]%s %s\n' "$C_OK" "$C_0" "$*"; }
warn() { printf '%s[WARN]%s %s\n' "$C_WARN" "$C_0" "$*"; }
err()  { printf '%s[FAIL]%s %s\n' "$C_ERR" "$C_0" "$*"; }
info() { printf '%s[INFO]%s %s\n' "$C_DIM" "$C_0" "$*"; }
step() { printf '\n%s==> %s%s\n' "$C_B" "$*" "$C_0"; }
die()  { err "$*"; exit 1; }

# 仓库根目录（scripts/server 的上两级），所有脚本都在这里执行 docker compose
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# docker compose v2 或老的 docker-compose
compose() {
  if docker compose version >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    die "找不到 docker compose（需要 Docker Compose v2）"
  fi
}

have() { command -v "$1" >/dev/null 2>&1; }

# 服务器公网 IPv4：优先用参数 / 环境变量，其次问外部服务（国内外各一个）
detect_public_ip() {
  local ip=""
  for u in https://ipv4.icanhazip.com https://api.ipify.org https://myip.ipip.net/s; do
    ip="$(curl -4 -fsS --max-time 5 "$u" 2>/dev/null | tr -d '[:space:]' | grep -Eo '^[0-9]+(\.[0-9]+){3}$' || true)"
    [ -n "$ip" ] && { echo "$ip"; return 0; }
  done
  return 1
}

# 118.196.109.22 → 118-196-109-22.sslip.io
sslip_host() { echo "${1//./-}.sslip.io"; }

# 端口是否被本机某个进程监听（不区分是不是我们自己的 nginx）
port_listening() {
  if have ss; then ss -ltnH "sport = :$1" 2>/dev/null | grep -q .
  elif have netstat; then netstat -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$1\$"
  else (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
  fi
}
