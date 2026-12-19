#!/usr/bin/env bash
# Writes dashboard/.env.production.local from SSM Parameter Store and Amazon Location.
# Run from the dashboard folder after kohra-ops (and ideally kohra-core) are deployed:
#   AWS_PROFILE=kohra AWS_REGION=ap-south-1 ./scripts/write-env.sh
set -euo pipefail
REGION="${AWS_REGION:-ap-south-1}"

get() { aws ssm get-parameter --region "$REGION" --name "$1" --query Parameter.Value --output text 2>/dev/null || true; }

WS_URL="$(get /kohra/wsUrl)"
POOL_ID="$(get /kohra/ops/userPoolId)"
CLIENT_ID="$(get /kohra/ops/userPoolClientId)"
KEY_NAME="$(get /kohra/ops/mapKeyName)"
KEY_NAME="${KEY_NAME:-kohra-dashboard-map}"
MAP_KEY="$(aws location describe-key --region "$REGION" --key-name "$KEY_NAME" --query Key --output text)"

cat > .env.production.local <<ENV
VITE_WS_URL=${WS_URL}
VITE_USER_POOL_ID=${POOL_ID}
VITE_USER_POOL_CLIENT_ID=${CLIENT_ID}
VITE_MAP_API_KEY=${MAP_KEY}
VITE_LOCATION_REGION=${REGION}
VITE_MAP_STYLE=Monochrome
# Part A's tollPlazas in km (replace the placeholders once known)
VITE_TOLL_PLAZAS_KM=${VITE_TOLL_PLAZAS_KM:-32,98,153}
ENV

echo "Wrote .env.production.local"
[ -z "$WS_URL" ] && echo "Note: /kohra/wsUrl isn't set yet (kohra-core not deployed), so the build will run on demo data."
[ -z "$POOL_ID" ] && echo "Note: Cognito IDs not found; is kohra-ops deployed in $REGION?"
exit 0
