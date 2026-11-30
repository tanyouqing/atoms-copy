#!/usr/bin/env bash
# 续期 Let's Encrypt 证书并让 nginx 重新加载。由定时任务每天跑两次，也可以手动执行。
#   sudo bash scripts/server/renew-certs.sh            # 只续期快到期的
#   sudo bash scripts/server/renew-certs.sh --dry-run  # 演练（不真正签发，验证续期链路是否通）
set -uo pipefail
source "$(dirname "$0")/lib.sh"
cd "$REPO_ROOT" || exit 1
CERTBOT_IMAGE="${CERTBOT_IMAGE:-certbot/certbot:latest}"

echo "---- $(date '+%F %T') renew $* ----"
[ -d certbot/conf/renewal ] || die "没有证书（先执行 enable-https.sh）"
docker run --rm \
  -v "$REPO_ROOT/certbot/conf:/etc/letsencrypt" \
  -v "$REPO_ROOT/certbot/www:/var/www/certbot" \
  "$CERTBOT_IMAGE" renew --non-interactive "$@"
rc=$?
# 无论是否真的换了证书都 reload 一次：开销很小，避免「证书换了 nginx 还在用旧的」
compose exec -T nginx nginx -s reload && ok "nginx 已重新加载" || err "nginx reload 失败：docker compose ps 看 nginx 状态"
for d in certbot/conf/live/*/; do
  [ -f "$d/fullchain.pem" ] && info "$(basename "$d") 到期：$(openssl x509 -enddate -noout -in "$d/fullchain.pem" | cut -d= -f2)"
done
exit $rc
