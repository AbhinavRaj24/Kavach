# kohra-ops (Part B)

SAM stack for Kohra Kavach's ops layer. Deploy from the repo root with `./deploy.sh ops`.

```
template.yaml                  the whole stack
src/contracts.ts               Part B's names for the shared contracts in @kohra/shared
src/functions/*/index.ts       Lambda entry points (bundled to dist/ by npm run build)
src/fogwall/cluster.ts         fog-wall rules (pure, unit-tested)
src/fogwall/handler.ts         Lambda: SharpSlowdown / HardStopConfirmed -> FogWallDetected
src/crash/ask-driver.ts        Step Functions task: record crash, send crash_check, wait for token
src/crash/driver-responded.ts  Lambda: CrashDriverResponded -> resume the flow (or follow-up if late)
src/crash/escalate.ts          Step Functions task: SNS patrol + SES family -> CrashEscalated
src/crash/record-step.ts       Step Functions task: record "driver_ok"
statemachine/crash-flow.asl.json
scripts/put-test-events.ts     end-to-end test on real AWS
dev/bus-dev.yaml               optional dev-only event bus with an event log
```

```bash
npm test -w @kohra/ops                          # 23 tests, no AWS needed
npm run test-events -w @kohra/ops -- fogwall    # also: crash, crash-ok [--email you@example.com]
```

## Rules

- **Fog wall:** 3+ different vehicles slowing sharply (or stopping) within 500 m, same direction, within 2 minutes. Advice is 30 km/h if a vehicle stopped, traffic fell to 20 km/h or less, or 5+ vehicles slowed; otherwise 40 km/h. Overlapping walls (within 300 m, active in the last 15 minutes) are merged, and the advice never relaxes while a wall is active. `FogWallDetected` is emitted only when a wall is new or changes.
- **Crash flow:** `CrashSuspected` starts `kohra-crash-flow`. It records the crash, sends `crash_check`, and waits up to 20 s for `CrashDriverResponded`. With no answer, or if asking fails, it notifies the patrol (SNS) and the family (SES), records every step and emits `CrashEscalated`. A late "I'm OK" sends the patrol a follow-up.

## kohra-incidents

PK `incidentId`; GSI `byType` (PK `gsiPk`, SK `ts`, epoch ms). Recent incidents for the briefing: query `byType` with `gsiPk = "fog_wall"` or `"crash"` and `ts >= now - 24h`. Rows with `gsiPk` starting `obs#` are the detector's short-term memory and expire after 10 minutes.

## Email

Email, not SMS: SMS to Indian numbers needs DLT registration. Patrol alerts go to an SNS email subscription (`PATROL_EMAIL`, confirm it once). Family emails go through SES from `ALERTS_FROM_EMAIL`, which must be a verified identity; in the SES sandbox the recipient must be verified as well.
