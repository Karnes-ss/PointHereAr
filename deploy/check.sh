#!/bin/sh
# Hourly health check. ALERT_URL accepts plain-text POST requests.
set -u
cd "$(dirname "$0")/.." || exit 1
PUBLIC_IP=$(sed -n 's/^PUBLIC_IP=//p' .env | tr -d '\r')
PUBLIC_HOST=$(sed -n 's/^PUBLIC_HOST=//p' .env | tr -d '\r')
address=${PUBLIC_HOST:-$PUBLIC_IP}
ALERT_URL=$(sed -n 's/^ALERT_URL=//p' .env | tr -d '\r')
# Alert if Caddy misses the usual renewal window.
MIN_HOURS=${MIN_HOURS:-36}

alert() {
  echo "$1"
  [ -n "$ALERT_URL" ] && curl -fsS -m 20 -d "PointHereAr $address: $1" "$ALERT_URL" >/dev/null
}

if ! curl -fsS -m 20 "https://$address/api/health" >/dev/null; then
  alert "Health check failed for https://$address/api/health"
  exit 1
fi
set -- -connect "$address:443"
if [ -n "$PUBLIC_HOST" ]; then
  set -- "$@" -servername "$PUBLIC_HOST"
fi
end=$(echo | openssl s_client "$@" 2>/dev/null | openssl x509 -noout -enddate | cut -d= -f2)
left=$(( ($(date -d "$end" +%s) - $(date +%s)) / 3600 ))
if [ "$left" -lt "$MIN_HOURS" ]; then
  alert "TLS certificate expires in $left hours. Check docker compose logs caddy for renewal errors."
  exit 1
fi
echo "OK: TLS certificate expires in $left hours"
