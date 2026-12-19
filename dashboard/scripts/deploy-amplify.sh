#!/usr/bin/env bash
# Builds the dashboard and deploys it to AWS Amplify Hosting without Git.
# First time only:
#   aws amplify create-app --name kohra-dashboard --region ap-south-1 --query app.appId --output text
#   aws amplify create-branch --app-id <APP_ID> --branch-name main --region ap-south-1
# Then each deploy:
#   AMPLIFY_APP_ID=<APP_ID> ./scripts/deploy-amplify.sh
set -euo pipefail
REGION="${AWS_REGION:-ap-south-1}"
APP_ID="${AMPLIFY_APP_ID:?Set AMPLIFY_APP_ID}"
BRANCH="${AMPLIFY_BRANCH:-main}"

npm run build
rm -f dist.zip && (cd dist && zip -qr ../dist.zip .)

read -r JOB_ID UPLOAD_URL < <(aws amplify create-deployment --region "$REGION" \
  --app-id "$APP_ID" --branch-name "$BRANCH" --query '[jobId,zipUploadUrl]' --output text)
curl -sS --fail -X PUT --upload-file dist.zip "$UPLOAD_URL"
aws amplify start-deployment --region "$REGION" --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB_ID" >/dev/null

DOMAIN="$(aws amplify get-app --region "$REGION" --app-id "$APP_ID" --query app.defaultDomain --output text)"
echo "Deploying job $JOB_ID. In a minute it will be live at: https://${BRANCH}.${DOMAIN}"
