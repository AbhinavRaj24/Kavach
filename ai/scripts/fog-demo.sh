#!/usr/bin/env bash
# Lay a demo fog bank over the live forecast (the real forecast is often clear), or clear it.
#   ai/scripts/fog-demo.sh 40 55 120 [hours]   fog from km 40 to 55, visibility 120 m, for 2 h (default)
#   ai/scripts/fog-demo.sh clear               back to the real forecast
#   ai/scripts/fog-demo.sh                     just run the forecast now
# Core turns on fog mode for vehicles in the bank; the dashboard draws it; the briefing reads it.
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
PROFILE="${AWS_PROFILE:-kohra}"
REGION="${AWS_REGION:-ap-south-1}"

case "${1:-}" in
  "") payload='{}' ;;
  clear) payload='{"demoFog":[]}' ;;
  *) payload="{\"demoFog\":[{\"fromKm\":${1},\"toKm\":${2:?toKm},\"visibilityM\":${3:?visibilityM},\"hours\":${4:-2}}]}" ;;
esac

out="$(mktemp)"
aws --profile "$PROFILE" --region "$REGION" lambda invoke \
  --function-name kohra-ai-forecast \
  --cli-binary-format raw-in-base64-out \
  --payload "$payload" "$out" >/dev/null
cat "$out"; echo
rm -f "$out"
