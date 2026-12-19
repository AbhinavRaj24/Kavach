#!/usr/bin/env bash
# Point the frontends at the deployed backend: writes .env.local in each app from SSM.
# Delete an app's .env.local to go back to the local mock.
#   DASHBOARD_AUTH=1 ./scripts/pull-env.sh   also turns on Cognito sign-in for the dashboard
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
PROFILE="${AWS_PROFILE:-kohra}"
REGION="${AWS_REGION:-ap-south-1}"
aws_() { aws --profile "$PROFILE" --region "$REGION" "$@"; }

get() { aws_ ssm get-parameter --name "$1" --query Parameter.Value --output text 2>/dev/null || true; }

WS_URL="$(get /kohra/wsUrl)"
BRIEFING_URL="$(get /kohra/briefingUrl)"

for app in driver-app simulator dashboard; do
  {
    echo "VITE_WS_URL=$WS_URL"
    [ -n "$BRIEFING_URL" ] && echo "VITE_BRIEFING_URL=$BRIEFING_URL"
  } > "$app/.env.local"
  echo "wrote $app/.env.local"
done

# Dashboard extras from the kohra-ops stack: the Amazon Location map key, and optionally Cognito.
KEY_NAME="$(get /kohra/ops/mapKeyName)"
if [ -n "$KEY_NAME" ]; then
  MAP_KEY="$(aws_ location describe-key --key-name "$KEY_NAME" --query Key --output text 2>/dev/null || true)"
  {
    echo "VITE_MAP_API_KEY=$MAP_KEY"
    echo "VITE_LOCATION_REGION=$REGION"
    echo "VITE_MAP_STYLE=Monochrome"
  } >> dashboard/.env.local
fi
if [ "${DASHBOARD_AUTH:-0}" = "1" ]; then
  {
    echo "VITE_USER_POOL_ID=$(get /kohra/ops/userPoolId)"
    echo "VITE_USER_POOL_CLIENT_ID=$(get /kohra/ops/userPoolClientId)"
  } >> dashboard/.env.local
  echo "dashboard: Cognito sign-in on"
fi
