#!/usr/bin/env bash
# Deploy a backend stack or a web app:
#   ./deploy.sh core | ops | ai | all              SAM stacks (core first: it creates the event bus)
#   ./deploy.sh driver-app | simulator | dashboard Amplify Hosting (HTTPS), built against the deployed backend
set -euo pipefail
cd "$(dirname "$0")"

PROFILE="${AWS_PROFILE:-kohra}"
REGION="${AWS_REGION:-ap-south-1}"
export PATH="$HOME/.local/bin:$PATH"
aws_() { aws --profile "$PROFILE" --region "$REGION" "$@"; }

# Current value of a stack parameter, empty if the stack or parameter doesn't exist.
stack_param() {
  local v
  v="$(aws_ cloudformation describe-stacks --stack-name "$1" \
    --query "Stacks[0].Parameters[?ParameterKey=='$2'].ParameterValue | [0]" --output text 2>/dev/null || true)"
  [ "$v" = "None" ] && v=""
  echo "$v"
}

deploy_stack() {
  local part="$1"
  local params=()
  if [ "$part" = "ops" ]; then
    # Set these in the environment to change them; otherwise the deployed values are kept.
    #   PATROL_EMAIL       inbox for patrol crash alerts (SNS, confirm the email after deploy)
    #   ALERTS_FROM_EMAIL  verified SES sender for family emails
    #   MAP_REFERERS       comma-separated sites allowed to use the map key
    local patrol="${PATROL_EMAIL-$(stack_param kohra-ops PatrolEmail)}"
    local from="${ALERTS_FROM_EMAIL-$(stack_param kohra-ops AlertsFromEmail)}"
    local referers="${MAP_REFERERS-$(stack_param kohra-ops MapAllowedReferers)}"
    local kv=()
    [ -n "$patrol" ] && kv+=("PatrolEmail=$patrol")
    [ -n "$from" ] && kv+=("AlertsFromEmail=$from")
    [ -n "$referers" ] && kv+=("MapAllowedReferers=$referers")
    [ "${#kv[@]}" -gt 0 ] && params=(--parameter-overrides "${kv[@]}")
  fi
  echo "==> building $part"
  npm run build -w "@kohra/$part"
  echo "==> deploying kohra-$part"
  sam deploy "${params[@]}" \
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

# Amplify Hosting, manual deployment (no Git connection needed).
# New AWS accounts may be held to one Amplify app, so every frontend is a branch of the
# same app: driver-app on "main" (https://main.<id>.amplifyapp.com), the others on a branch
# named after them (https://dashboard.<id>.amplifyapp.com).
deploy_web() {
  local app="$1" name="kohra-driver-app" branch="main"
  [ "$app" = "driver-app" ] || branch="$app"
  echo "==> pointing $app at the deployed backend"
  ./scripts/pull-env.sh >/dev/null
  echo "==> building $app"
  npm run build -w "@kohra/$app"

  local app_id
  app_id="$(aws_ amplify list-apps --query "apps[?name=='$name'].appId | [0]" --output text)"
  if [ "$app_id" = "None" ] || [ -z "$app_id" ]; then
    echo "==> creating Amplify app $name"
    app_id="$(aws_ amplify create-app --name "$name" --platform WEB --tags project=kohra-kavach --query app.appId --output text)"
  fi
  if ! aws_ amplify get-branch --app-id "$app_id" --branch-name "$branch" >/dev/null 2>&1; then
    aws_ amplify create-branch --app-id "$app_id" --branch-name "$branch" --stage PRODUCTION >/dev/null
  fi

  local zip
  zip="$(mktemp -d)/site.zip"
  (cd "$app/dist" && python3 -I -c "import zipfile,os,sys
with zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED) as z:
    [z.write(os.path.join(r,f), os.path.relpath(os.path.join(r,f),'.')) for r,_,fs in os.walk('.') for f in fs]" "$zip")

  local job url
  read -r job url < <(aws_ amplify create-deployment --app-id "$app_id" --branch-name "$branch" --query "[jobId, zipUploadUrl]" --output text)
  curl -sSf -X PUT -H "Content-Type: application/zip" --upload-file "$zip" "$url" >/dev/null
  aws_ amplify start-deployment --app-id "$app_id" --branch-name "$branch" --job-id "$job" >/dev/null

  echo -n "==> deploying"
  local status=PENDING
  for _ in $(seq 1 60); do
    status="$(aws_ amplify get-job --app-id "$app_id" --branch-name "$branch" --job-id "$job" --query job.summary.status --output text)"
    case "$status" in SUCCEED|FAILED|CANCELLED) break ;; esac
    echo -n "."; sleep 3
  done
  echo " $status"
  [ "$status" = "SUCCEED" ] || exit 1
  echo "==> https://$branch.$app_id.amplifyapp.com"
}

case "${1:-}" in
  core|ops|ai) deploy_stack "$1" ;;
  all) deploy_stack core; deploy_stack ops; deploy_stack ai ;;
  driver-app|simulator|dashboard) deploy_web "$1" ;;
  *) echo "usage: $0 core|ops|ai|all|driver-app|simulator|dashboard"; exit 1 ;;
esac
