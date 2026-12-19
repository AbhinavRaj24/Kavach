/**
 * Fog-wall detection: pure logic, no AWS calls, so it can be unit-tested.
 *
 * Rule from the team plan: three or more vehicles slowing sharply within
 * 500 m of each other, in the same direction, within 2 minutes.
 */
import type { Dir } from "../contracts.js";

export interface Observation {
  vehicleId: string;
  ts: number;
  chainageM: number;
  dir: Dir;
  fromKmh: number;
  toKmh: number;
  /** A hard stop (vehicle stopped) is stronger evidence than a slowdown. */
  kind: "slowdown" | "hardstop";
}

export interface DetectedWall {
  dir: Dir;
  chainageStartM: number;
  chainageEndM: number;
  vehicleIds: string[];
  suggestedKmh: 30 | 40;
  hasHardStop: boolean;
}

export interface WallRecord {
  wallId: string;
  dir: Dir;
  chainageStartM: number;
  chainageEndM: number;
  vehicleIds: string[];
  suggestedKmh: 30 | 40;
  firstTs: number;
  lastTs: number;
}

export const RULES = {
  windowMs: 2 * 60 * 1000,
  radiusM: 500,
  minVehicles: 3,
  /** Walls not refreshed for this long count as cleared. */
  activeForMs: 15 * 60 * 1000,
  /** Two walls closer than this are treated as the same wall. */
  mergeGapM: 300,
  /** Strong evidence: drop to this speed or below means "slow to 30". */
  severeToKmh: 20,
  severeVehicleCount: 5,
};

/** Keep the most recent observation per vehicle, same direction, inside the time window. */
export function recentByVehicle(obs: Observation[], dir: Dir, nowTs: number): Observation[] {
  const latest = new Map<string, Observation>();
  for (const o of obs) {
    if (o.dir !== dir) continue;
    if (o.ts < nowTs - RULES.windowMs || o.ts > nowTs + 5_000) continue;
    const prev = latest.get(o.vehicleId);
    if (!prev || o.ts > prev.ts) latest.set(o.vehicleId, o);
  }
  return [...latest.values()];
}

/**
 * Look for a 500 m stretch that contains the newest observation and at least
 * three distinct vehicles. Returns the densest such stretch, or null.
 */
export function detectWall(newest: Observation, recent: Observation[]): DetectedWall | null {
  const all = recentByVehicle([...recent, newest], newest.dir, newest.ts);
  if (all.length < RULES.minVehicles) return null;

  const sorted = [...all].sort((a, b) => a.chainageM - b.chainageM);
  let best: Observation[] = [];

  // Every candidate window starts at one observation's chainage and spans 500 m.
  for (const start of sorted) {
    const lo = start.chainageM;
    const hi = lo + RULES.radiusM;
    if (newest.chainageM < lo || newest.chainageM > hi) continue;
    const inside = sorted.filter((o) => o.chainageM >= lo && o.chainageM <= hi);
    const tighter =
      inside.length === best.length &&
      span(inside) < span(best);
    if (inside.length > best.length || tighter) best = inside;
  }

  if (best.length < RULES.minVehicles) return null;

  const hasHardStop = best.some((o) => o.kind === "hardstop");
  const minTo = Math.min(...best.map((o) => o.toKmh));
  const severe =
    hasHardStop || minTo <= RULES.severeToKmh || best.length >= RULES.severeVehicleCount;

  return {
    dir: newest.dir,
    chainageStartM: Math.round(best[0]!.chainageM),
    chainageEndM: Math.round(best[best.length - 1]!.chainageM),
    vehicleIds: best.map((o) => o.vehicleId).sort(),
    suggestedKmh: severe ? 30 : 40,
    hasHardStop,
  };
}

function span(o: Observation[]): number {
  if (o.length === 0) return Infinity;
  return o[o.length - 1]!.chainageM - o[0]!.chainageM;
}

/** Find an active wall in the same direction that overlaps (or nearly touches) the detected one. */
export function findOverlapping(
  detected: DetectedWall,
  walls: WallRecord[],
  nowTs: number,
): WallRecord | undefined {
  return walls
    .filter((w) => w.dir === detected.dir && nowTs - w.lastTs <= RULES.activeForMs)
    .find(
      (w) =>
        detected.chainageStartM <= w.chainageEndM + RULES.mergeGapM &&
        detected.chainageEndM >= w.chainageStartM - RULES.mergeGapM,
    );
}

export interface MergeResult {
  wall: WallRecord;
  /** True when the wall is new, or its stretch, vehicle count or speed changed. */
  changed: boolean;
}

/** Create a new wall, or grow an existing one. */
export function mergeWall(
  detected: DetectedWall,
  existing: WallRecord | undefined,
  nowTs: number,
  newId: () => string,
): MergeResult {
  if (!existing) {
    return {
      changed: true,
      wall: {
        wallId: newId(),
        dir: detected.dir,
        chainageStartM: detected.chainageStartM,
        chainageEndM: detected.chainageEndM,
        vehicleIds: detected.vehicleIds,
        suggestedKmh: detected.suggestedKmh,
        firstTs: nowTs,
        lastTs: nowTs,
      },
    };
  }

  const vehicleIds = [...new Set([...existing.vehicleIds, ...detected.vehicleIds])].sort();
  const wall: WallRecord = {
    ...existing,
    chainageStartM: Math.min(existing.chainageStartM, detected.chainageStartM),
    chainageEndM: Math.max(existing.chainageEndM, detected.chainageEndM),
    vehicleIds,
    // Never relax a speed advice while the wall is active.
    suggestedKmh: Math.min(existing.suggestedKmh, detected.suggestedKmh) as 30 | 40,
    lastTs: nowTs,
  };
  const changed =
    wall.chainageStartM !== existing.chainageStartM ||
    wall.chainageEndM !== existing.chainageEndM ||
    wall.vehicleIds.length !== existing.vehicleIds.length ||
    wall.suggestedKmh !== existing.suggestedKmh;
  return { wall, changed };
}
