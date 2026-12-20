/**
 * End-to-end check of the warning engine against the deployed stack.
 *
 *   npm run e2e -w @kohra/core              (uses /kohra/wsUrl from SSM via VITE_WS_URL in driver-app/.env.local, or WS_URL)
 *
 * Places test vehicles on the corridor, stops one, and checks who gets warned, at which
 * step, that nothing is announced twice, that the stop clears when the vehicle drives
 * off, that toll-plaza stops are rejected, that a fog wall warns traffic behind it, and that
 * an unanswered crash check ends with help notified (through the ops crash flow).
 */
import WebSocket from "ws";
import { readFileSync } from "node:fs";
import { PutEventsCommand, EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { fromIni } from "@aws-sdk/credential-providers";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { AWS_PROFILE, AWS_REGION, BUS_NAME, TABLES, type Dir, type FogModeMsg, type PositionFix, type ServerMsg, type WarningMsg } from "@kohra/shared";
import { fromChainage } from "@kohra/shared/corridor";

const WS_URL =
  process.env.WS_URL ??
  readFileSync(new URL("../../driver-app/.env.local", import.meta.url), "utf8").match(/VITE_WS_URL=(.*)/)?.[1]?.trim();
if (!WS_URL) throw new Error("set WS_URL or run scripts/pull-env.sh");

const run = Date.now().toString(36);
const id = (n: string) => `e2e-${run}-${n}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fix(name: string, chainageM: number, dir: Dir, speedKmh: number): PositionFix {
  const p = fromChainage(chainageM);
  return { vehicleId: id(name), ts: Date.now(), lat: p.lat, lon: p.lon, speedKmh, heading: Math.round(dir === 1 ? p.bearingDeg : (p.bearingDeg + 180) % 360), kind: "car" };
}

async function connect(role: "simulator" | "dashboard") {
  const ws = new WebSocket(WS_URL!);
  const inbox: ServerMsg[] = [];
  ws.on("message", (m) => inbox.push(JSON.parse(String(m))));
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ action: "join", role }));
  await sleep(500);
  return { ws, inbox, send: (m: object) => ws.send(JSON.stringify(m)) };
}

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const warningsFor = (inbox: ServerMsg[], name: string) => inbox.filter((m): m is WarningMsg => m.type === "warning" && m.vehicleId === id(name));
/**
 * Warnings about the lead's stop only. Other hazards can be live nearby: the ops fog-wall
 * detector may mark a wall from this test's own stop and slowdowns, and the simulator may
 * have left hazards on the road.
 */
const stopWarningsFor = (inbox: ServerMsg[], name: string) => warningsFor(inbox, name).filter((w) => w.hazardId.startsWith(`stop-${id("lead")}-`));

/** Remove hazards and vehicles left by any e2e run, so runs don't see each other. */
const credentials = fromIni({ profile: process.env.AWS_PROFILE ?? AWS_PROFILE });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: AWS_REGION, credentials }));
async function cleanup() {
  for (const [table, key] of [[TABLES.hazards, "hazardId"], [TABLES.vehicles, "vehicleId"]] as const) {
    const items = (await ddb.send(new ScanCommand({ TableName: table, ProjectionExpression: key }))).Items ?? [];
    await Promise.all(items.filter((i) => String(i[key]).includes("e2e-")).map((i) => ddb.send(new DeleteCommand({ TableName: table, Key: { [key]: i[key] } }))));
  }
}
await cleanup();

const dash = await connect("dashboard");
const sim = await connect("simulator");
// Ack every first warning, like a phone would.
sim.ws.on("message", (raw) => {
  const m = JSON.parse(String(raw)) as ServerMsg;
  if (m.type === "warning") sim.send({ action: "ack", vehicleId: m.vehicleId, warningId: m.warningId, receivedTs: Date.now() });
});

const STOP = 62000;
// lead, two followers in range, one out of range, one on the other carriageway
const batch = (items: PositionFix[]) => sim.send({ action: "pos_batch", items });
batch([fix("lead", STOP, 1, 80), fix("f1", STOP - 800, 1, 80), fix("f2", STOP - 1600, 1, 80), fix("far", STOP - 3000, 1, 80), fix("opp", STOP - 500, -1, 80)]);
await sleep(1500);
batch([fix("lead", STOP + 20, 1, 80), fix("f1", STOP - 780, 1, 80), fix("f2", STOP - 1580, 1, 80), fix("far", STOP - 2980, 1, 80), fix("opp", STOP - 520, -1, 80)]);
await sleep(1500);

// 1. Hard stop: who is warned, at which step, how fast
const p = fromChainage(STOP + 20);
const t0 = Date.now();
sim.send({ action: "hardstop", vehicleId: id("lead"), ts: t0, lat: p.lat, lon: p.lon, speedBeforeKmh: 80, peakDecelMs2: 7 });
for (let i = 0; i < 40 && stopWarningsFor(sim.inbox, "f2").length === 0; i++) await sleep(50);
const firstArrival = Date.now() - t0;
await sleep(2500);
const f1 = stopWarningsFor(sim.inbox, "f1"), f2 = stopWarningsFor(sim.inbox, "f2");
check("follower 800 m behind warned at 700 m step", f1[0]?.voiceKey === "stopped_700", f1.map((w) => `${w.voiceKey} ${w.distanceM}m`).join(", "));
check("follower 1600 m behind warned at 1500 m step", f2[0]?.voiceKey === "stopped_1500", f2.map((w) => w.voiceKey).join(", "));
check("vehicle 3 km behind not warned", stopWarningsFor(sim.inbox, "far").length === 0);
check("other carriageway not warned", stopWarningsFor(sim.inbox, "opp").length === 0);
check("stopped vehicle not warned about itself", stopWarningsFor(sim.inbox, "lead").length === 0);
check("hard stop -> warning at the follower within 1 s", firstArrival < 1000, `${firstArrival} ms, measured on one clock`);
const hs = dash.inbox.find((m) => m.type === "event" && m.event.type === "HardStopConfirmed" && m.event.detail.vehicleId === id("lead"));
check("dashboard got HardStopConfirmed", !!hs);
const ws = dash.inbox.find((m) => m.type === "event" && m.event.type === "WarningsSent");
check("dashboard got WarningsSent after acks", !!ws, ws && ws.type === "event" && ws.event.type === "WarningsSent" ? JSON.stringify(ws.event.detail) : "");

// 2. Closing in: new steps announced once each
batch([fix("lead", STOP + 20, 1, 0), fix("f1", STOP - 400, 1, 50), fix("f2", STOP - 900, 1, 60), fix("far", STOP - 1800, 1, 80)]);
await sleep(1500);
batch([fix("lead", STOP + 20, 1, 0), fix("f1", STOP - 390, 1, 40), fix("f2", STOP - 890, 1, 55), fix("far", STOP - 1790, 1, 80)]);
await sleep(1500);
const f1b = stopWarningsFor(sim.inbox, "f1").map((w) => w.voiceKey);
const f2b = stopWarningsFor(sim.inbox, "f2").map((w) => w.voiceKey);
const farb = stopWarningsFor(sim.inbox, "far").map((w) => w.voiceKey);
check("f1 re-warned at 300 m step, once", JSON.stringify(f1b) === JSON.stringify(["stopped_700", "stopped_300"]), f1b.join(", "));
check("f2 re-warned at 700 m step, once", JSON.stringify(f2b) === JSON.stringify(["stopped_1500", "stopped_700"]), f2b.join(", "));
check("far vehicle warned once it comes in range", JSON.stringify(farb) === JSON.stringify(["stopped_1500"]), farb.join(", "));

// 3. The stopped vehicle drives off: hazard clears, no more warnings
batch([fix("lead", STOP + 300, 1, 40)]);
await sleep(2500); // let the 1 s hazard cache expire
const before = stopWarningsFor(sim.inbox, "f1").length;
batch([fix("f1", STOP - 150, 1, 40)]);
await sleep(1500);
check("no warnings after the stopped vehicle drove off", stopWarningsFor(sim.inbox, "f1").length === before);

// 4. Toll plaza stop is rejected
const toll = fromChainage(38423);
const n = sim.inbox.length;
batch([fix("tollcar", 38423, 1, 0), fix("tollf", 38000, 1, 60)]);
await sleep(800);
sim.send({ action: "hardstop", vehicleId: id("tollcar"), ts: Date.now(), lat: toll.lat, lon: toll.lon, speedBeforeKmh: 70, peakDecelMs2: 6 });
await sleep(1500);
check("hard stop at a toll plaza is rejected", warningsFor(sim.inbox.slice(n), "tollf").length === 0);

// 5. Sharp slowdown reaches the bus (and the dashboard)
batch([fix("slow", 90000, 1, 90)]);
await sleep(1000);
batch([fix("slow", 90020, 1, 45)]);
await sleep(2000);
check(
  "sharp slowdown emitted",
  dash.inbox.some((m) => m.type === "event" && m.event.type === "SharpSlowdown" && m.event.detail.vehicleId === id("slow")),
);

// 6. Fog wall from Part B: traffic up to 3 km behind is warned
batch([fix("fw", 67500, 1, 80)]);
await sleep(1500);
const eb = new EventBridgeClient({ region: AWS_REGION, credentials });
await eb.send(
  new PutEventsCommand({
    Entries: [
      {
        EventBusName: BUS_NAME,
        Source: "kohra.ops",
        DetailType: "FogWallDetected",
        Detail: JSON.stringify({ wallId: id("wall"), dir: 1, chainageStartM: 69600, chainageEndM: 70000, suggestedKmh: 40, vehicleCount: 4, ts: Date.now() }),
      },
    ],
  }),
);
await sleep(3000);
const fw = warningsFor(sim.inbox, "fw");
check("fog wall warns a vehicle 2.1 km behind at the 2000 m step", fw[0]?.voiceKey === "fogwall_2000" && fw[0]?.suggestedKmh === 40, fw.map((w) => w.voiceKey).join(", "));

// 7. Stage 1 "braking ahead": short range, soft; strong when corroborated or very hard; upgraded by a stop
const B = 80000;
batch([fix("bl", B, 1, 80), fix("b2", B - 100, 1, 80), fix("bf", B - 200, 1, 80), fix("bfar", B - 500, 1, 80)]);
await sleep(1200);
batch([fix("bl", B + 10, 1, 75), fix("b2", B - 90, 1, 78), fix("bf", B - 190, 1, 80), fix("bfar", B - 490, 1, 80)]);
await sleep(1200);
const bp = fromChainage(B + 10);
sim.send({ action: "braking", vehicleId: id("bl"), ts: Date.now(), lat: bp.lat, lon: bp.lon, speedBeforeKmh: 80, speedNowKmh: 62, decelMs2: 5 });
await sleep(1500);
const bf1 = warningsFor(sim.inbox, "bf");
check("braking warns a vehicle 200 m behind, soft", bf1[0]?.hazard === "hard_braking" && bf1[0]?.level === "soft" && bf1[0]?.voiceKey === "braking_150", bf1.map((w) => `${w.voiceKey}/${w.level}`).join(", "));
check("braking does not warn 500 m behind (range 300 m)", warningsFor(sim.inbox, "bfar").length === 0);
const b2p = fromChainage(B - 90);
sim.send({ action: "braking", vehicleId: id("b2"), ts: Date.now(), lat: b2p.lat, lon: b2p.lon, speedBeforeKmh: 78, speedNowKmh: 60, decelMs2: 5 });
await sleep(1500);
const bf2 = warningsFor(sim.inbox, "bf").filter((w) => w.hazardId.includes(id("b2")));
check("second vehicle braking nearby makes it strong", bf2[0]?.level === "strong" && bf2[0]?.voiceKey === "braking_strong_150", bf2.map((w) => `${w.voiceKey}/${w.level}`).join(", "));
sim.send({ action: "hardstop", vehicleId: id("bl"), ts: Date.now(), lat: bp.lat, lon: bp.lon, speedBeforeKmh: 80, peakDecelMs2: 6 });
await sleep(1500);
const up = warningsFor(sim.inbox, "bf").filter((w) => w.hazard === "stopped_vehicle");
check("braking vehicle that stops upgrades to 'vehicle stopped'", up.length === 1, up.map((w) => w.voiceKey).join(", "));
const S = 85000;
batch([fix("sl", S, 1, 90), fix("sf", S - 250, 1, 90)]);
await sleep(1200);
const sp = fromChainage(S);
sim.send({ action: "braking", vehicleId: id("sl"), ts: Date.now(), lat: sp.lat, lon: sp.lon, speedBeforeKmh: 90, speedNowKmh: 66, decelMs2: 6.6 });
await sleep(1500);
const sf = warningsFor(sim.inbox, "sf");
check("very hard braking alone is strong", sf[0]?.level === "strong", sf.map((w) => `${w.voiceKey}/${w.level}`).join(", "));

// 7b. Crash flow through ops (Step Functions): crash_check, no answer, help_notified after ~20 s
const C = 88000;
batch([fix("cr", C, 1, 70)]);
await sleep(1200);
const cp = fromChainage(C);
const tc = Date.now();
sim.send({ action: "crash", vehicleId: id("cr"), ts: tc, lat: cp.lat, lon: cp.lon, peakG: 6.5 });
const crashMsg = (type: "crash_check" | "help_notified") => sim.inbox.find((m) => m.type === type && m.vehicleId === id("cr"));
for (let i = 0; i < 50 && !crashMsg("crash_check"); i++) await sleep(100);
check("crash -> 'Are you OK?' reaches the vehicle", !!crashMsg("crash_check"), `${Date.now() - tc} ms`);
for (let i = 0; i < 40 && !crashMsg("help_notified"); i++) await sleep(1000);
const hn = crashMsg("help_notified");
check("no answer -> help notified after the 20 s check", !!hn && Date.now() - tc >= 20000, hn && hn.type === "help_notified" ? `${Math.round((Date.now() - tc) / 1000)} s, ${hn.notified.join(", ")}` : "");
check("dashboard got CrashEscalated", dash.inbox.some((m) => m.type === "event" && m.event.type === "CrashEscalated" && m.event.detail.vehicleId === id("cr")));

// 8. Fog mode: a phone inside a dense-fog stretch of the forecast is told on entry, change and exit
const FOG_FROM = 95000;
const savedFog = (await ddb.send(new GetCommand({ TableName: TABLES.fogRisk, Key: { id: "current" } }))).Item;
const phone = new WebSocket(WS_URL!);
const phoneInbox: ServerMsg[] = [];
phone.on("message", (m) => phoneInbox.push(JSON.parse(String(m))));
await new Promise((r) => phone.on("open", r));
for (const name of ["fog", "fogopp"]) phone.send(JSON.stringify({ action: "join", role: "vehicle", vehicleId: id(name), kind: "car", lang: "en" }));
await sleep(800);
const pos = (name: string, m: number, dir: Dir) => phone.send(JSON.stringify({ action: "pos", ...fix(name, m, dir, 70) }));
const fogMsgs = (name: string) => phoneInbox.filter((m): m is FogModeMsg => m.type === "fog_mode" && m.vehicleId === id(name));
pos("fog", FOG_FROM - 2000, 1);
await sleep(800);
await eb.send(
  new PutEventsCommand({
    Entries: [
      {
        EventBusName: BUS_NAME,
        Source: "kohra.ai",
        DetailType: "FogRiskUpdated",
        Detail: JSON.stringify({
          validUntil: Date.now() + 120_000,
          segments: [
            { dir: 1, fromM: FOG_FROM, toM: FOG_FROM + 5000, visibilityM: 300, risk: "dense" },
            { dir: 1, fromM: FOG_FROM + 5000, toM: FOG_FROM + 8000, visibilityM: 120, risk: "very_dense" },
          ],
        }),
      },
    ],
  }),
);
await sleep(11_000); // core caches the fog risk for 10 s
pos("fog", FOG_FROM + 1000, 1);
pos("fogopp", FOG_FROM + 1000, -1);
await sleep(1200);
pos("fog", FOG_FROM + 1100, 1);
await sleep(1200);
const onMsgs = fogMsgs("fog");
check("fog mode on entering a dense stretch, once", onMsgs.length === 1 && onMsgs[0]!.on && onMsgs[0]!.risk === "dense" && onMsgs[0]!.suggestedKmh === 60, onMsgs.map((m) => m.reason).join(" | "));
check("no fog mode on the other carriageway", fogMsgs("fogopp").length === 0);
pos("fog", FOG_FROM + 6000, 1);
await sleep(1200);
pos("fog", FOG_FROM + 9000, 1);
await sleep(1200);
const seq = fogMsgs("fog").map((m) => (m.on ? m.risk : "off"));
check("fog mode follows the stretch: dense, very dense, off", JSON.stringify(seq) === JSON.stringify(["dense", "very_dense", "off"]), seq.join(", "));
const dash2 = await connect("dashboard");
await sleep(500);
const fr = dash2.inbox.find((m) => m.type === "event" && m.event.type === "FogRiskUpdated");
check("a new dashboard gets the fog risk in force", !!fr && fr.type === "event" && fr.event.type === "FogRiskUpdated" && fr.event.detail.segments.length === 2);
dash2.ws.close();
phone.close();
// Put back the real forecast's fog risk.
if (savedFog) await ddb.send(new PutCommand({ TableName: TABLES.fogRisk, Item: savedFog }));
else await ddb.send(new DeleteCommand({ TableName: TABLES.fogRisk, Key: { id: "current" } }));

sim.ws.close();
dash.ws.close();
await cleanup();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
