#!/usr/bin/env bash
# 安装证书自动续期定时任务（每天 03:17 和 15:17 各跑一次），可重复执行，不会重复添加。
#   sudo bash scripts/server/install-renew-cron.sh
#   sudo bash scripts/server/install-renew-cron.sh --remove   # 删除
set -euo pipefail
source "$(dirname "$0")/lib.sh"
cd "$REPO_ROOT"

have crontab || die "没有 crontab 命令：Ubuntu/Debian 执行 apt install -y cron，CentOS 执行 yum install -y cronie，然后重试"
LINE="17 3,15 * * * cd $REPO_ROOT && PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin bash scripts/server/renew-certs.sh >> $REPO_ROOT/certbot/renew.log 2>&1"
current="$(crontab -l 2>/dev/null | grep -v 'scripts/server/renew-certs.sh' || true)"
if [ "${1:-}" = "--remove" ]; then
  printf '%s\n' "$current" | crontab -
  ok "已删除自动续期定时任务"; exit 0
fi
printf '%s\n%s\n' "$current" "$LINE" | sed '/^$/d' | crontab -
ok "已安装自动续期定时任务："
crontab -l | grep renew-certs.sh | sed 's/^/    /'
info "续期日志：$REPO_ROOT/certbot/renew.log"
