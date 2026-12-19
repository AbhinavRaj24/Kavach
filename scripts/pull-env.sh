#!/usr/bin/env bash
# Point the frontends at the deployed backend: writes .env.local in each app from SSM.
# Delete an app's .env.local to go back to the local mock.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
PROFILE="${AWS_PROFILE:-kohra}"
REGION="${AWS_REGION:-ap-south-1}"

get() { aws ssm get-parameter --name "$1" --query Parameter.Value --output text --profile "$PROFILE" --region "$REGION" 2>/dev/null || true; }

WS_URL="$(get /kohra/wsUrl)"
BRIEFING_URL="$(get /kohra/briefingUrl)"

for app in driver-app simulator dashboard; do
  {
    echo "VITE_WS_URL=$WS_URL"
    [ -n "$BRIEFING_URL" ] && echo "VITE_BRIEFING_URL=$BRIEFING_URL"
  } > "$app/.env.local"
  echo "wrote $app/.env.local"
done
