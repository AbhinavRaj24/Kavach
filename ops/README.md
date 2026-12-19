# kohra-ops (Part B)

SAM stack for Kohra Kavach's ops layer. Deploy guide: `../DEPLOY.md`.

```
template.yaml                  the whole stack
src/contracts.ts               Part B's copy of the shared contracts (switch to shared/types.ts later)
src/fogwall/cluster.ts         fog-wall rules (pure, unit-tested)
src/fogwall/handler.ts         Lambda: SharpSlowdown / HardStopConfirmed -> FogWallDetected
src/crash/ask-driver.ts        Step Functions task: record crash, send crash_check, wait for token
src/crash/driver-responded.ts  Lambda: CrashDriverResponded -> resume the flow (or follow-up if late)
src/crash/escalate.ts          Step Functions task: SNS patrol + SES family -> CrashEscalated
src/crash/record-step.ts       Step Functions task: record "driver_ok"
statemachine/crash-flow.asl.json
scripts/put-test-events.ts     end-to-end test on real AWS
dev/bus-dev.yaml               dev-only event bus with an event log
```

```bash
npm ci && npm test && sam build && sam deploy --guided
```

## Rules

- **Fog wall:** 3+ different vehicles slowing sharply (or stopping) within 500 m, same direction, within 2 minutes. Advice is 30 km/h if a vehicle stopped, traffic fell to 20 km/h or less, or 5+ vehicles slowed; otherwise 40 km/h. Overlapping walls (within 300 m, active in the last 15 minutes) are merged, and the advice never relaxes while a wall is active. `FogWallDetected` is emitted only when a wall is new or changes.
- **Crash flow:** `CrashSuspected` starts `kohra-crash-flow`. It records the crash, sends `crash_check`, and waits up to 20 s for `CrashDriverResponded`. With no answer, or if asking fails, it notifies the patrol (SNS) and the family (SES), records every step and emits `CrashEscalated`. A late "I'm OK" sends the patrol a follow-up.
