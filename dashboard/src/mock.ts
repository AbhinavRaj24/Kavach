/**
 * Built-in demo scenario for building and filming the dashboard without the
 * real backend. It replays the same message shapes Part A's WebSocket sends.
 * Loops every 150 seconds.
 */
import { fromChainage, type Corridor } from "./corridor";
import type { Action } from "./store";
import type { BusEvent, Dir, Kind, VehiclePos } from "./types";

interface SimCar {
  vehicleId: string;
  kind: Kind;
  sim: boolean;
  dir: Dir;
  chainageM: number;
  cruiseKmh: number;
  speedKmh: number;
  /** Seconds left stopped, when scripted. */
  hold?: number;
}

const LOOP_S = 150;
const KINDS: Kind[] = ["car", "car", "car", "truck", "truck", "bus", "car", "bike"];

export function startMock(corridor: Corridor, dispatch: (a: Action) => void): () => void {
  const L = corridor.lengthM;
  const wallAt = Math.min(127_000, L * 0.78);
  const crash2At = Math.min(60_000, L * 0.37);
  let cars: SimCar[] = [];
  let t = 0;

  const seed = () => {
    cars = Array.from({ length: 44 }, (_, i) => {
      const dir: Dir = i % 2 === 0 ? 1 : -1;
      const kind = KINDS[i % KINDS.length];
      const cruise = kind === "truck" ? 62 : kind === "bus" ? 72 : kind === "bike" ? 58 : 84;
      return {
        vehicleId: `${kind}-${(i + 101).toString(36)}`,
        kind,
        sim: !(i === 3 || i === 10),
        dir,
        chainageM: ((i * 9_173) % Math.floor(L)) + 500,
        cruiseKmh: cruise + (i % 5) * 3,
        speedKmh: cruise,
      };
    });
    // Three cars approaching the fog wall towards Agra, one more behind them.
    const lead = [cars[0], cars[2], cars[4], cars[6]];
    lead.forEach((c, k) => (c.chainageM = wallAt - 1_600 - k * 450));
  };

  const pos = (c: SimCar): VehiclePos => {
    const [lon, lat] = fromChainage(corridor, c.chainageM);
    return { vehicleId: c.vehicleId, kind: c.kind, sim: c.sim, lat, lon, chainageM: c.chainageM, dir: c.dir, speedKmh: c.speedKmh, ts: now() };
  };

  const send = (event: BusEvent) => dispatch({ type: "event", event, at: Date.now() });
  const now = () => Date.now();

  const inWall = (c: SimCar) => c.dir === 1 && t >= 8 && c.chainageM > wallAt - 2_200 && c.chainageM < wallAt + 600;

  const script: Record<number, () => void> = {
    2: () =>
      send({
        type: "FogRiskUpdated",
        detail: {
          validUntil: now() + 6 * 3600_000,
          segments: ([1, -1] as Dir[]).flatMap((dir) => [
            { dir, fromM: L * 0.55, toM: L * 0.72, visibilityM: 180, risk: "dense" as const },
            { dir, fromM: L * 0.72, toM: L * 0.86, visibilityM: 40, risk: "very_dense" as const },
            { dir, fromM: L * 0.18, toM: L * 0.26, visibilityM: 160, risk: "dense" as const },
          ]),
        },
      }),
    8: () => slow(cars[0], 31),
    11: () => slow(cars[2], 28),
    14: () => {
      slow(cars[4], 26);
      send({
        type: "FogWallDetected",
        detail: { wallId: "fogwall-demo", dir: 1, chainageStartM: Math.round(cars[4].chainageM), chainageEndM: Math.round(cars[0].chainageM), suggestedKmh: 40, vehicleCount: 3, ts: now() },
      });
    },
    20: () => {
      const c = cars[6];
      c.speedKmh = 0;
      c.hold = 70;
      const [lon, lat] = fromChainage(corridor, c.chainageM);
      send({ type: "HardStopConfirmed", detail: { hazardId: "hz-demo", vehicleId: c.vehicleId, ts: now(), lat, lon, chainageM: c.chainageM, dir: 1, speedBeforeKmh: 58 } });
    },
    21: () => send({ type: "WarningsSent", detail: { hazardId: "hz-demo", recipients: 6, p50LatencyMs: 380, maxLatencyMs: 870 } }),
    24: () =>
      send({
        type: "FogWallDetected",
        detail: { wallId: "fogwall-demo", dir: 1, chainageStartM: Math.round(cars[6].chainageM), chainageEndM: Math.round(cars[0].chainageM), suggestedKmh: 30, vehicleCount: 4, ts: now() },
      }),
    33: () => send({ type: "WarningsSent", detail: { hazardId: "hz-demo", recipients: 9, p50LatencyMs: 410, maxLatencyMs: 940 } }),
    45: () => {
      const c = cars[8];
      c.chainageM = wallAt + 150;
      c.speedKmh = 0;
      c.hold = 200;
      const [lon, lat] = fromChainage(corridor, c.chainageM);
      send({ type: "CrashSuspected", detail: { crashId: "crash-demo-1", vehicleId: c.vehicleId, ts: now(), lat, lon, chainageM: c.chainageM, dir: 1, peakG: 6.4 } });
    },
    65: () => {
      const c = cars[8];
      const [lon, lat] = fromChainage(corridor, c.chainageM);
      send({ type: "CrashEscalated", detail: { crashId: "crash-demo-1", vehicleId: c.vehicleId, lat, lon, notified: ["patrol", "family r***@gmail.com"] } });
    },
    84: () => {
      const c = cars[9];
      c.chainageM = crash2At;
      c.speedKmh = 0;
      c.hold = 15;
      const [lon, lat] = fromChainage(corridor, c.chainageM);
      send({ type: "CrashSuspected", detail: { crashId: "crash-demo-2", vehicleId: c.vehicleId, ts: now(), lat, lon, chainageM: c.chainageM, dir: -1, peakG: 4.3 } });
    },
    91: () => send({ type: "CrashDriverResponded", detail: { crashId: "crash-demo-2", vehicleId: cars[9].vehicleId, ok: true } }),
  };

  function slow(c: SimCar, toKmh: number) {
    const from = c.speedKmh;
    c.speedKmh = toKmh;
    const [lon, lat] = fromChainage(corridor, c.chainageM);
    send({ type: "SharpSlowdown", detail: { vehicleId: c.vehicleId, ts: now(), lat, lon, chainageM: c.chainageM, dir: c.dir, fromKmh: from, toKmh } });
  }

  const step = () => {
    t += 1;
    if (t >= LOOP_S) {
      t = 0;
      dispatch({ type: "reset" });
      seed();
    }
    script[t]?.();
    for (const c of cars) {
      if (c.hold !== undefined) {
        c.hold -= 1;
        if (c.hold > 0) continue;
        c.hold = undefined;
        c.speedKmh = 25;
      }
      const target = inWall(c) ? 30 : c.cruiseKmh;
      c.speedKmh += Math.sign(target - c.speedKmh) * Math.min(6, Math.abs(target - c.speedKmh));
      c.chainageM += (c.dir * c.speedKmh) / 3.6;
      if (c.chainageM > L) c.chainageM -= L;
      if (c.chainageM < 0) c.chainageM += L;
    }
    dispatch({ type: "positions", ts: now(), vehicles: cars.map(pos) });
  };

  seed();
  step();
  const timer = window.setInterval(step, 1000);
  return () => window.clearInterval(timer);
}
