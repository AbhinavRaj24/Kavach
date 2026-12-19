# Kohra Kavach, Part B (Ops): deploy guide

Part B is two folders that drop straight into the team repo:

| Folder | What it is | AWS services |
|---|---|---|
| `ops/` | SAM stack `kohra-ops`: the `kohra-incidents` table, the fog-wall detector, the crash-escalation flow, patrol alerts, dashboard sign-in and the map key | Lambda (Node.js 22), EventBridge rules, DynamoDB, Step Functions, SNS, SES, Cognito, Amazon Location Service, SSM |
| `dashboard/` | The patrol and fleet dashboard (React + Vite + MapLibre) | Amazon Location Service maps, Cognito sign-in, Amplify Hosting |

**Already checked in the build workspace:** 23 backend tests (detector rules plus every Lambda with mocked AWS), 6 dashboard tests, `cfn-lint`, `sam validate --lint`, `sam build`, the dashboard production build, and screenshots of the dashboard running the demo scenario on desktop and mobile.
**Not yet checked:** a real deploy. That needs your AWS account, so follow the steps below. Allow about 45 minutes the first time.

---

## 0. Put it in the repo (commit small)

Copy `ops/` and `dashboard/` into `kohra-kavach/` on your `part-b` branch. Commit in a few steps rather than one big drop, because judges check that the history matches the event dates:

```bash
git checkout part-b
git add ops/template.yaml ops/package.json ops/package-lock.json ops/tsconfig.json ops/samconfig.toml ops/.gitignore ops/dev
git commit -m "ops: SAM stack for incidents, crash flow, Cognito and map key"
git add ops/src ops/statemachine
git commit -m "ops: fog-wall detector and crash escalation flow"
git add ops/test ops/scripts
git commit -m "ops: tests and end-to-end test events"
git add dashboard
git commit -m "dashboard: map, road strip, live feed and delivery panel"
git push -u origin part-b
```

Then open a pull request to `main` for Raj.

## 1. Prerequisites (10 minutes)

- AWS CLI v2, AWS SAM CLI (1.120 or newer), Node.js 22, `zip` and `curl`.
- A profile for the shared account:
  ```bash
  aws configure --profile kohra        # region: ap-south-1
  export AWS_PROFILE=kohra AWS_REGION=ap-south-1
  ```
- Your IAM user needs to create CloudFormation stacks, IAM roles, Lambda, DynamoDB, Step Functions, EventBridge rules, SNS, SES, Cognito, Location, SSM, S3 and Amplify resources. For a 2-day hackathon the quick option is for Raj to attach `AdministratorAccess` to your IAM user, then remove it afterwards.

## 2. Pick the event bus

```bash
aws events describe-event-bus --name kohra-bus
```

- **If it exists** (kohra-core is deployed), use `kohra-bus`.
- **If it doesn't**, deploy the dev bus so you're not blocked:
  ```bash
  aws cloudformation deploy --template-file ops/dev/bus-dev.yaml --stack-name kohra-bus-dev
  ```
  It also copies every `kohra.*` event into the CloudWatch log group `/aws/events/kohra-bus-dev`, so you can see what Part B emits.

## 3. Email setup (5 minutes)

Use email, not SMS: SMS to Indian numbers needs DLT registration.

- **Patrol alerts (SNS):** any inbox. You'll confirm the subscription after deploying.
- **Family alerts (SES):** verify a sender address, then click the link AWS emails you:
  ```bash
  aws sesv2 create-email-identity --email-identity alerts.yourname@gmail.com
  ```
  New accounts are in the **SES sandbox**, which only delivers to verified addresses. So also verify the address you'll type as the "family" email in the driver app for the demo, for example a teammate's:
  ```bash
  aws sesv2 create-email-identity --email-identity teammate@gmail.com
  ```

## 4. Deploy `kohra-ops`

```bash
cd ops
npm ci
npm test            # 23 tests should pass
sam build
sam deploy --guided
```

Answers for the guided prompts:

| Prompt | Answer |
|---|---|
| Stack Name | `kohra-ops` |
| AWS Region | `ap-south-1` |
| EventBusName | `kohra-bus`, or `kohra-bus-dev` from step 2 |
| PatrolEmail | the patrol inbox |
| AlertsFromEmail | the SES sender you verified (leave empty to skip family emails) |
| MapAllowedReferers | leave empty for now (step 7 locks it down) |
| Confirm changes before deploy | `Y` |
| Allow SAM CLI IAM role creation | `Y` |
| Disable rollback | `N` |
| Save arguments to configuration file | `Y` |

After it finishes, open the **"AWS Notification - Subscription Confirmation"** email in the patrol inbox and click **Confirm subscription**.

The stack writes its outputs to SSM: `/kohra/ops/incidentsTable`, `/kohra/ops/userPoolId`, `/kohra/ops/userPoolClientId`, `/kohra/ops/mapKeyName` and `/kohra/ops/crashFlowArn`.

## 5. Test the backend on AWS (5 minutes)

From `ops/`, using the bus you chose:

```bash
npx tsx scripts/put-test-events.ts fogwall  --bus kohra-bus-dev
npx tsx scripts/put-test-events.ts crash    --bus kohra-bus-dev --email teammate@gmail.com
npx tsx scripts/put-test-events.ts crash-ok --bus kohra-bus-dev
```

What you should see:

| Test | Where to look | Expected |
|---|---|---|
| `fogwall` | CloudWatch log group `/aws/lambda/kohra-ops-fogwall-detector` | "fog wall detected" (3 vehicles, 40 km/h), then "fog wall grew" (4 vehicles, 30 km/h) |
| `fogwall` | `/aws/events/kohra-bus-dev` (dev bus only) | Two `FogWallDetected` events from `kohra.ops` |
| `crash` | Step Functions console, `kohra-crash-flow`, newest execution | The graph goes "Ask driver: Are you OK?", then after 20 s "No answer: notify family and patrol" |
| `crash` | Patrol and family inboxes | Emails within about 25 seconds |
| `crash-ok` | Same execution graph | Ends at "Driver is OK", and no emails are sent |
| any | DynamoDB `kohra-incidents` | Crash rows with every step and its time, plus fog-wall rows |

On the real `kohra-bus`, tell Raj before running these: the test events pretend to come from `kohra.core`.

## 6. Create dashboard logins

There's no public sign-up. Create one login per teammate:

```bash
POOL=$(aws ssm get-parameter --name /kohra/ops/userPoolId --query Parameter.Value --output text)
aws cognito-idp admin-create-user --user-pool-id "$POOL" --username patrol@example.com \
  --user-attributes Name=email,Value=patrol@example.com Name=email_verified,Value=true --message-action SUPPRESS
aws cognito-idp admin-set-user-password --user-pool-id "$POOL" --username patrol@example.com \
  --password 'ChooseAStrongOne-2026' --permanent
```

## 7. Build and host the dashboard

**Locally, without AWS** (demo data, plain map):

```bash
cd dashboard
npm ci
npm run dev          # open http://localhost:5173/?mock=1
```

**Locally, against AWS:**

```bash
./scripts/write-env.sh      # reads SSM and the map key into .env.production.local
npm run build && npx vite preview
```

If `/kohra/wsUrl` isn't published yet (kohra-core not deployed), the build runs on demo data and says so in the yellow banner. Rebuild once Part A publishes it.

**Host on Amplify (no Git needed):**

```bash
APP_ID=$(aws amplify create-app --name kohra-dashboard --query app.appId --output text)
aws amplify create-branch --app-id "$APP_ID" --branch-name main
AMPLIFY_APP_ID="$APP_ID" ./scripts/deploy-amplify.sh
```

It prints the live URL, for example `https://main.d1abc2xyz.amplifyapp.com`. Then lock the map key to your sites by running the guided deploy again. Keep your earlier answers, and at the **MapAllowedReferers** prompt paste:

```
https://main.d1abc2xyz.amplifyapp.com/*,http://localhost:5173/*,http://localhost:4173/*
```

```bash
cd ../ops
sam deploy --guided
```

Raj owns the final Amplify integration, so give him the app ID.

## 8. Hand-off: confirm these with Raj

1. **Fog-wall stretch direction.** `FogWallDetected` always has `chainageStartM <= chainageEndM`, in plain numeric order. Traffic heading towards Agra (`dir +1`) enters the wall at `chainageStartM`; traffic towards Greater Noida (`dir -1`) enters at `chainageEndM`. Raj's "warn 3 km back" must use the right end for each direction.
2. **The `event` message envelope.** The plan doesn't define `KohraEvent`. The dashboard accepts the raw EventBridge shape (`"detail-type"` plus `detail`) and the camelCase `detailType`. Forwarding the EventBridge event as-is is simplest.
3. **SendToVehicle.** Part B emits `SendToVehicle` (source `kohra.ops`) with `{ vehicleId, message: { type: "crash_check", crashId } }`. Part A needs a rule for it.
4. **emergencyEmail.** The family email only works if `CrashSuspected` carries the `emergencyEmail` from the driver's `join`.
5. **Toll plazas.** The road strip shows toll plazas from `VITE_TOLL_PLAZAS_KM`. The defaults (32, 98, 153 km) are placeholders; use Part A's `tollPlazas`.
6. **Corridor file.** The dashboard build copies `shared/corridor/yamuna.geojson` automatically when it exists, so the map matches Part A's chainage. Until then it uses an approximate line.
7. **For Part C:** `kohra-incidents` has a `byType` index (PK `gsiPk`, SK `ts`). To get recent incidents for the briefing, query `gsiPk = "fog_wall"` or `gsiPk = "crash"` with `ts >= now - 24h`. Rows with `gsiPk` starting `obs#` are the detector's short-term memory and expire after 10 minutes.
8. **Optional:** there's a `help_notified` voice clip, but no vehicle message type that plays it after escalation. If Raj wants it, Part A can send it when it sees `CrashEscalated`.

## 9. How Part B scores on each judging criterion

| Criterion | What Part B contributes |
|---|---|
| Idea and impact | Turns single warnings into a road-level picture: fog walls found from several vehicles at once, and a crash flow that reaches family and patrol when a driver can't answer |
| Built on AWS | Lambda, EventBridge, DynamoDB, Step Functions, SNS, SES, Cognito, Amazon Location Service and Amplify, each with a clear job, all as code in one SAM template |
| Design and usability | One screen: map, a straight-line strip of both carriageways, and a plain-English event feed. Clicking an event or a hazard flies the map to it. It works on a phone too |
| Execution | Tested rules (3 vehicles, 500 m, 2 minutes; no relaxing of speed advice; no duplicate walls), a fail-safe crash flow that escalates if asking the driver fails, and a late "I'm OK" that updates the patrol |
| Demo video | Gives the video its "where AWS fits" shots: the Step Functions graph, an email arriving and the live map |

## 10. What to film for Part B (about 40 seconds of the video)

1. The dashboard during the simulator run: a fog wall appears on the map and the strip, and the delivery-time panel updates.
2. A crash in the simulator: the dashboard shows "Possible crash: asking driver", then the **Step Functions execution graph** turns green step by step.
3. The family email arriving on a real phone about 20 seconds later, and the dashboard marker changing to "Help notified".
4. One CloudWatch log line from the detector ("fog wall detected").

Say on screen that the vehicles are simulated. The dashboard's yellow "Demo data" banner appears only in demo mode, so film the live mode.

## Troubleshooting

| Problem | Fix |
|---|---|
| `sam build`: "Cannot find esbuild" | Run `npm ci` in `ops/` first; esbuild is a project dependency |
| Deploy fails: `kohra-incidents` already exists | A failed earlier deploy left the table. Delete it in the DynamoDB console, then redeploy |
| Deploy fails with AccessDenied | Your IAM user is missing permissions (step 1) |
| No crash-flow execution | Check the bus name matches, and that the event has source `kohra.core` and detail-type `CrashSuspected` |
| Family email doesn't arrive | In the SES sandbox the recipient must be verified. The crash row in DynamoDB shows the reason under `notifyFailures` |
| Map is blank | Open the browser console. A 403 means the key value, region or referer list is wrong; rerun `write-env.sh` and rebuild |
| Sign-in fails | Create the user and set a permanent password (step 6) |
| Dashboard says "Connection lost" | `/kohra/wsUrl` is wrong or kohra-core is down. Check the URL starts with `wss://` |

## Cost and clean-up

Everything is pay-per-request, so demo traffic costs very little. Amazon Location has a free trial for new accounts, and Step Functions, SNS and SES have free tiers. After the hackathon:

```bash
sam delete --stack-name kohra-ops
aws cloudformation delete-stack --stack-name kohra-bus-dev
```

Remind Part C to list the AI coding tools you used (including Claude) in the writeup, as the rules require.
