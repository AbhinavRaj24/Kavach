/**
 * End-to-end test for Part B on real AWS: puts fake Part A events on the bus.
 * Uses the "kohra" AWS CLI profile (override with AWS_PROFILE).
 *
 *   npx tsx scripts/put-test-events.ts fogwall [--bus kohra-bus]
 *   npx tsx scripts/put-test-events.ts crash --email you@example.com [--bus kohra-bus]
 *   npx tsx scripts/put-test-events.ts crash-ok --email you@example.com      (driver answers after 5 s)
 *
 * These events use source "kohra.core" to stand in for Part A. On kohra-bus they
 * also reach core: the fog wall warns real vehicles near km 127 towards Agra.
 */
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { fromIni } from "@aws-sdk/credential-providers";
import { AWS_PROFILE, AWS_REGION } from "@kohra/shared";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const scenario = args[0];
const flag = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const bus = flag("bus", "kohra-bus")!;
const eb = new EventBridgeClient({ region: AWS_REGION, credentials: fromIni({ profile: process.env.AWS_PROFILE ?? AWS_PROFILE }) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function put(detailType: string, detail: object) {
  const out = await eb.send(
    new PutEventsCommand({
      Entries: [{ EventBusName: bus, Source: "kohra.core", DetailType: detailType, Detail: JSON.stringify(detail) }],
    }),
  );
  if (out.FailedEntryCount) throw new Error(JSON.stringify(out.Entries));
  console.log(`put ${detailType}`, detail);
}

async function fogwall() {
  // Near the Mathura stretch (about km 127 from Greater Noida), towards Agra.
  const t = Date.now();
  await put("SharpSlowdown", { vehicleId: "test-car-1", ts: t, chainageM: 126_800, dir: 1, fromKmh: 88, toKmh: 35 });
  await sleep(1500);
  await put("SharpSlowdown", { vehicleId: "test-bus-2", ts: t + 1500, chainageM: 127_000, dir: 1, fromKmh: 76, toKmh: 30 });
  await sleep(1500);
  await put("SharpSlowdown", { vehicleId: "test-truck-3", ts: t + 3000, chainageM: 127_150, dir: 1, fromKmh: 70, toKmh: 28 });
  console.log("\n→ Expect FogWallDetected (40 km/h, 3 vehicles). Check CloudWatch logs for kohra-ops-fogwall-detector.");
  await sleep(3000);
  await put("HardStopConfirmed", {
    hazardId: `hz-${randomUUID()}`, vehicleId: "test-car-4", ts: t + 6000,
    lat: 27.4021, lon: 77.8265, chainageM: 127_250, dir: 1, speedBeforeKmh: 64,
  });
  console.log("→ Expect the same wall to grow (4 vehicles) and the advice to drop to 30 km/h.");
}

async function crash(answer: boolean) {
  const email = flag("email");
  const crashId = `crash-test-${Date.now()}`;
  await put("CrashSuspected", {
    crashId, vehicleId: "test-car-9", ts: Date.now(), lat: 27.4021, lon: 77.8265,
    chainageM: 127_250, dir: 1, peakG: 6.4, ...(email ? { emergencyEmail: email } : {}),
  });
  if (answer) {
    await sleep(5000);
    await put("CrashDriverResponded", { crashId, vehicleId: "test-car-9", ok: true });
    console.log("\n→ Expect the kohra-crash-flow execution to end in 'Driver is OK' with no emails.");
  } else {
    console.log("\n→ Expect an execution of kohra-crash-flow: after 20 s it escalates and emails patrol (and family if SES is set up).");
  }
  console.log(`  Crash ID: ${crashId}`);
}

const run: Record<string, () => Promise<void>> = {
  fogwall,
  crash: () => crash(false),
  "crash-ok": () => crash(true),
};
const task = scenario ? run[scenario] : undefined;
if (!task) {
  console.error("Usage: tsx scripts/put-test-events.ts <fogwall|crash|crash-ok> [--email you@example.com] [--bus kohra-bus]");
  process.exit(1);
}
task().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
