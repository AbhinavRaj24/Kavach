/**
 * End-to-end check of the warning engine against the deployed stack.
 *
 *   npm run e2e -w @kohra/core              (uses /kohra/wsUrl from SSM via VITE_WS_URL in driver-app/.env.local, or WS_URL)
 *
 * Places test vehicles on the corridor, stops one, and checks who gets warned, at which
 * step, that nothing is announced twice, that the stop clears when the vehicle drives
 * off, that toll-plaza stops are rejected, and that a fog wall warns traffic behind it.
 */
import WebSocket from "ws";
import { readFileSync } from "node:fs";
import { PutEventsCommand, EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { fromIni } from "@aws-sdk/credential-providers";
import { AWS_PROFILE, AWS_REGION, BUS_NAME, type Dir, type PositionFix, type ServerMsg, type WarningMsg } from "@kohra/shared";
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
for (let i = 0; i < 40 && warningsFor(sim.inbox, "f2").length === 0; i++) await sleep(50);
const firstArrival = Date.now() - t0;
await sleep(2500);
const f1 = warningsFor(sim.inbox, "f1"), f2 = warningsFor(sim.inbox, "f2");
check("follower 800 m behind warned at 700 m step", f1[0]?.voiceKey === "stopped_700", f1.map((w) => `${w.voiceKey} ${w.distanceM}m`).join(", "));
check("follower 1600 m behind warned at 1500 m step", f2[0]?.voiceKey === "stopped_1500", f2.map((w) => w.voiceKey).join(", "));
check("vehicle 3 km behind not warned", warningsFor(sim.inbox, "far").length === 0);
check("other carriageway not warned", warningsFor(sim.inbox, "opp").length === 0);
check("stopped vehicle not warned about itself", warningsFor(sim.inbox, "lead").length === 0);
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
const f1b = warningsFor(sim.inbox, "f1").map((w) => w.voiceKey);
const f2b = warningsFor(sim.inbox, "f2").map((w) => w.voiceKey);
const farb = warningsFor(sim.inbox, "far").map((w) => w.voiceKey);
check("f1 re-warned at 300 m step, once", JSON.stringify(f1b) === JSON.stringify(["stopped_700", "stopped_300"]), f1b.join(", "));
check("f2 re-warned at 700 m step, once", JSON.stringify(f2b) === JSON.stringify(["stopped_1500", "stopped_700"]), f2b.join(", "));
check("far vehicle warned once it comes in range", JSON.stringify(farb) === JSON.stringify(["stopped_1500"]), farb.join(", "));

// 3. The stopped vehicle drives off: hazard clears, no more warnings
batch([fix("lead", STOP + 300, 1, 40)]);
await sleep(2500); // let the 1 s hazard cache expire
const before = warningsFor(sim.inbox, "f1").length;
batch([fix("f1", STOP - 150, 1, 40)]);
await sleep(1500);
check("no warnings after the stopped vehicle drove off", warningsFor(sim.inbox, "f1").length === before);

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
const eb = new EventBridgeClient({ region: AWS_REGION, credentials: fromIni({ profile: process.env.AWS_PROFILE ?? AWS_PROFILE }) });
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

sim.ws.close();
dash.ws.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
