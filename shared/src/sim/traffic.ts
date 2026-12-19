/**
 * A tiny traffic model on the corridor, shared by the mock server and the simulator.
 * Vehicles follow the one ahead, can only "see" as far as the fog allows, and can be
 * forced to stop. With a short visibility and no warnings, a forced stop causes a pileup.
 */
import { fromChainage, corridor } from "../corridor";
import type { Dir, PositionFix, VehicleKind } from "../types";

export interface SimVehicle {
  vehicleId: string;
  kind: VehicleKind;
  dir: Dir;
  chainageM: number;
  speedKmh: number;
  cruiseKmh: number;
  /** forced to stop (the lead vehicle in the demo) */
  stopping: boolean;
  crashed: boolean;
  /** a warning told this vehicle to slow down for something this far ahead (chainage) */
  warnedHazardChainageM?: number;
}

export interface TrafficOptions {
  /** how far drivers can see, in metres (fog) */
  visibilityM: number;
  /** driver reaction time once they see a hazard, in seconds */
  reactionS: number;
}

const BRAKE_MS2 = 6; // firm braking
const ACCEL_MS2 = 1.2;
const MIN_GAP_M = 6;

export function makeVehicles(opts: { count: number; dir: Dir; startChainageM: number; spacingM: number; seed?: number }): SimVehicle[] {
  let s = opts.seed ?? 7;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const kinds: VehicleKind[] = ["car", "car", "truck", "bus", "car", "truck"];
  return Array.from({ length: opts.count }, (_, i) => {
    const kind = kinds[i % kinds.length]!;
    const cruise = kind === "car" ? 80 + rand() * 20 : 60 + rand() * 15;
    return {
      vehicleId: `sim-${opts.dir === 1 ? "a" : "g"}${String(i + 1).padStart(2, "0")}`,
      kind,
      dir: opts.dir,
      chainageM: opts.startChainageM - opts.dir * i * opts.spacingM,
      speedKmh: cruise,
      cruiseKmh: cruise,
      stopping: false,
      crashed: false,
    };
  });
}

/** Advance the model by dtS seconds. Returns ids of vehicles that crashed in this step. */
export function step(vehicles: SimVehicle[], dtS: number, opts: TrafficOptions): string[] {
  const crashedNow: string[] = [];
  for (const v of vehicles) {
    if (v.crashed) continue;
    const ahead = nearestAhead(vehicles, v);
    const v0 = v.speedKmh / 3.6;
    let target = v.cruiseKmh / 3.6;

    if (v.stopping) target = 0;

    // Seen hazard: the vehicle ahead, if within visibility. Reaction time eats into the gap.
    if (ahead && ahead.gapM <= opts.visibilityM) {
      const usable = ahead.gapM - v0 * opts.reactionS - MIN_GAP_M;
      const safe = Math.sqrt(Math.max(0, (ahead.v.speedKmh / 3.6) ** 2 + 2 * BRAKE_MS2 * Math.max(0, usable)));
      target = Math.min(target, safe);
    }

    // Warned hazard: slow down early so we can stop before it.
    if (v.warnedHazardChainageM !== undefined) {
      const dist = (v.warnedHazardChainageM - v.chainageM) * v.dir - MIN_GAP_M * 3;
      if (dist < -50) v.warnedHazardChainageM = undefined;
      else target = Math.min(target, Math.sqrt(2 * (BRAKE_MS2 * 0.5) * Math.max(0, dist)));
    }

    const a = target < v0 ? -BRAKE_MS2 : ACCEL_MS2;
    const v1 = Math.max(0, a < 0 ? Math.max(target, v0 + a * dtS) : Math.min(target, v0 + a * dtS));
    v.chainageM += v.dir * ((v0 + v1) / 2) * dtS;
    v.speedKmh = v1 * 3.6;

    if (ahead && (ahead.v.chainageM - v.chainageM) * v.dir <= 2) {
      v.crashed = true;
      v.speedKmh = 0;
      v.chainageM = ahead.v.chainageM - v.dir * 2;
      crashedNow.push(v.vehicleId);
    }
    v.chainageM = Math.max(0, Math.min(corridor.lengthM, v.chainageM));
  }
  return crashedNow;
}

function nearestAhead(vehicles: SimVehicle[], v: SimVehicle): { v: SimVehicle; gapM: number } | undefined {
  let best: { v: SimVehicle; gapM: number } | undefined;
  for (const o of vehicles) {
    if (o === v || o.dir !== v.dir) continue;
    const gap = (o.chainageM - v.chainageM) * v.dir;
    if (gap > 0 && (!best || gap < best.gapM)) best = { v: o, gapM: gap };
  }
  return best;
}

export function toFixes(vehicles: SimVehicle[], ts = Date.now()): PositionFix[] {
  return vehicles.map((v) => {
    const p = fromChainage(v.chainageM);
    const heading = v.dir === 1 ? p.bearingDeg : (p.bearingDeg + 180) % 360;
    return { vehicleId: v.vehicleId, ts, lat: p.lat, lon: p.lon, speedKmh: Math.round(v.speedKmh * 10) / 10, heading: Math.round(heading), kind: v.kind };
  });
}
