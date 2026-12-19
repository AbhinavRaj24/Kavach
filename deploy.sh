#!/usr/bin/env bash
# Deploy one or more stacks: ./deploy.sh core | ops | ai | all
# Order matters: core creates the event bus the others listen on.
set -euo pipefail
cd "$(dirname "$0")"

PROFILE="${AWS_PROFILE:-kohra}"
REGION="${AWS_REGION:-ap-south-1}"
export PATH="$HOME/.local/bin:$PATH"

deploy() {
  local part="$1"
  echo "==> building $part"
  npm run build -w "@kohra/$part"
  echo "==> deploying kohra-$part"
  sam deploy \
    --template-file "$part/template.yaml" \
    --stack-name "kohra-$part" \
    --resolve-s3 \
    --s3-prefix "kohra-$part" \
    --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND \
    --region "$REGION" \
    --profile "$PROFILE" \
    --tags project=kohra-kavach \
    --no-confirm-changeset \
    --no-fail-on-empty-changeset
}

case "${1:-}" in
  core|ops|ai) deploy "$1" ;;
  all) deploy core; deploy ops; deploy ai ;;
  *) echo "usage: $0 core|ops|ai|all"; exit 1 ;;
esac
