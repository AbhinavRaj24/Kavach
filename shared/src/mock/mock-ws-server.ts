/**
 * Local stand-in for the core WebSocket, so the dashboard and driver app can be built
 * before the real backend is ready. Speaks exactly the contracts in ../types.ts.
 *
 *   npm run mock:ws          -> ws://localhost:8787
 *
 * Dashboards get live positions for ~24 virtual vehicles plus a scripted scenario
 * that repeats every 90 s: fog risk, a hard stop, warnings, slowdowns, a fog wall,
 * a suspected crash and its escalation.
 * Vehicles (role "vehicle") get a warning countdown and a crash check.
 */
import { WebSocketServer, type WebSocket } from "ws";
import { makeVehicles, step, toFixes, type SimVehicle } from "../sim/traffic";
import { toChainage } from "../corridor";
import { sampleEvent } from "./samples";
import { voiceKeyFor, type ClientMsg, type EventType, type ServerMsg, type VehicleState } from "../index";

const PORT = Number(process.env.PORT ?? 8787);
const SCENARIO_S = 90;
const wss = new WebSocketServer({ port: PORT });

type Client = { ws: WebSocket; role?: "vehicle" | "simulator" | "dashboard"; vehicleId?: string };
const clients = new Set<Client>();

const send = (c: Client, m: ServerMsg) => c.ws.readyState === c.ws.OPEN && c.ws.send(JSON.stringify(m));
const toDashboards = (m: ServerMsg) => clients.forEach((c) => c.role === "dashboard" && send(c, m));

const vehicles: SimVehicle[] = [
  ...makeVehicles({ count: 14, dir: 1, startChainageM: 63000, spacingM: 220 }),
  ...makeVehicles({ count: 10, dir: -1, startChainageM: 58000, spacingM: 260, seed: 3 }),
];
const lead = vehicles[0]!;

wss.on("connection", (ws) => {
  const c: Client = { ws };
  clients.add(c);
  ws.on("close", () => clients.delete(c));
  ws.on("message", (raw) => {
    let m: ClientMsg;
    try {
      m = JSON.parse(String(raw));
    } catch {
      return send(c, { type: "error", message: "invalid JSON" });
    }
    switch (m.action) {
      case "join":
        c.role = m.role;
        c.vehicleId = m.vehicleId;
        send(c, { type: "joined", role: m.role, vehicleId: m.vehicleId, serverTs: Date.now() });
        if (m.role === "vehicle" && m.vehicleId) runVehicleDemo(c, m.vehicleId);
        break;
      case "ping":
        send(c, { type: "pong", ts: m.ts, serverTs: Date.now() });
        break;
      case "pos": {
        const { chainageM } = toChainage(m.lat, m.lon);
        toDashboards({
          type: "positions",
          ts: Date.now(),
          vehicles: [{ vehicleId: m.vehicleId, kind: m.kind ?? "car", sim: false, lat: m.lat, lon: m.lon, chainageM, dir: 1, speedKmh: m.speedKmh, ts: m.ts }],
        });
        break;
      }
      default:
        console.log("[mock] received", m.action);
    }
  });
});

/* Positions: 1 Hz to dashboards. */
setInterval(() => {
  step(vehicles, 1, { visibilityM: 60, reactionS: 1.2 });
  const ts = Date.now();
  const states: VehicleState[] = toFixes(vehicles, ts).map((f, i) => ({
    vehicleId: f.vehicleId,
    kind: f.kind ?? "car",
    sim: true,
    lat: f.lat,
    lon: f.lon,
    chainageM: Math.round(vehicles[i]!.chainageM),
    dir: vehicles[i]!.dir,
    speedKmh: f.speedKmh,
    ts,
  }));
  toDashboards({ type: "positions", ts, vehicles: states });
}, 1000);

/* Scripted scenario for dashboards. */
const script: [number, EventType, () => Parameters<typeof sampleEvent>[1]][] = [
  [2, "FogRiskUpdated", () => ({})],
  [10, "HardStopConfirmed", () => ({ chainageM: lead.chainageM, vehicleId: lead.vehicleId })],
  [11, "WarningsSent", () => ({})],
  [16, "SharpSlowdown", () => ({ chainageM: lead.chainageM - 300, vehicleId: vehicles[1]!.vehicleId })],
  [18, "SharpSlowdown", () => ({ chainageM: lead.chainageM - 500, vehicleId: vehicles[2]!.vehicleId })],
  [20, "SharpSlowdown", () => ({ chainageM: lead.chainageM - 650, vehicleId: vehicles[3]!.vehicleId })],
  [22, "FogWallDetected", () => ({ chainageM: lead.chainageM })],
  [40, "CrashSuspected", () => ({ chainageM: vehicles[15]!.chainageM, dir: -1, vehicleId: vehicles[15]!.vehicleId })],
  [62, "CrashEscalated", () => ({ chainageM: vehicles[15]!.chainageM, dir: -1, vehicleId: vehicles[15]!.vehicleId })],
];
let t = 0;
setInterval(() => {
  t = (t + 1) % SCENARIO_S;
  if (t === 10) lead.stopping = true;
  if (t === 0) {
    vehicles.splice(0, vehicles.length, ...makeVehicles({ count: 14, dir: 1, startChainageM: 63000, spacingM: 220 }), ...makeVehicles({ count: 10, dir: -1, startChainageM: 58000, spacingM: 260, seed: 3 }));
  }
  for (const [at, type, opts] of script) if (at === t) toDashboards({ type: "event", event: sampleEvent(type, opts()) });
}, 1000);

/* For a real phone joined as a vehicle: a stopped-vehicle countdown, then a crash check. */
function runVehicleDemo(c: Client, vehicleId: string) {
  const hazardId = `hz-mock-${Date.now().toString(36)}`;
  const sourceTs = Date.now();
  [1000, 700, 500, 300, 200].forEach((d, i) =>
    setTimeout(() => send(c, { type: "warning", vehicleId, warningId: `w-${hazardId}-${d}`, hazardId, hazard: "stopped_vehicle", distanceM: d, suggestedKmh: 30, voiceKey: voiceKeyFor("stopped_vehicle", d), sourceTs, sentTs: Date.now() }), 5000 + i * 3000),
  );
  setTimeout(() => send(c, { type: "crash_check", vehicleId, crashId: `cr-mock-${Date.now().toString(36)}` }), 25000);
}

console.log(`[mock] Kohra mock WebSocket on ws://localhost:${PORT}`);
