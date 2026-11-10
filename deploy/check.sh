#!/bin/sh
# Hourly from cron: alert when the site is down or the HTTPS certificate is not being renewed.
# Reads PUBLIC_IP and ALERT_URL from the .env next to docker-compose.yml. ALERT_URL is a
# notification endpoint that accepts a plain-text POST, e.g. https://ntfy.sh/<your-secret-topic>.
set -u
cd "$(dirname "$0")/.." || exit 1
PUBLIC_IP=$(sed -n 's/^PUBLIC_IP=//p' .env | tr -d '\r')
ALERT_URL=$(sed -n 's/^ALERT_URL=//p' .env | tr -d '\r')
# Caddy renews when about a third of the 160-hour lifetime is left; below this, renewal is failing
MIN_HOURS=${MIN_HOURS:-36}

alert() {
  echo "$1"
  [ -n "$ALERT_URL" ] && curl -fsS -m 20 -d "PointHereAr $PUBLIC_IP: $1" "$ALERT_URL" >/dev/null
}

if ! curl -fsS -m 20 "https://$PUBLIC_IP/api/health" >/dev/null; then
  alert "网站打不开（https://$PUBLIC_IP/api/health 无响应）"
  exit 1
fi
end=$(echo | openssl s_client -connect "$PUBLIC_IP:443" 2>/dev/null | openssl x509 -noout -enddate | cut -d= -f2)
left=$(( ($(date -d "$end" +%s) - $(date +%s)) / 3600 ))
if [ "$left" -lt "$MIN_HOURS" ]; then
  alert "证书还剩 $left 小时到期，自动续期可能失败，请查看 docker compose logs caddy"
  exit 1
fi
echo "ok: 证书还剩 $left 小时"
