/**
 * Fog-wall detector. Triggered by SharpSlowdown and HardStopConfirmed from Part A.
 *
 * 1. Remember the observation (10-minute TTL row in kohra-incidents).
 * 2. Look at the last 2 minutes of observations in the same direction.
 * 3. If 3+ vehicles slowed sharply within 500 m, mark a fog wall,
 *    merge it with any active wall nearby, store it, and emit FogWallDetected.
 */
import type { EventBridgeEvent } from "aws-lambda";
import { randomUUID } from "node:crypto";
import type { FogWallDetected, HardStopConfirmed, SharpSlowdown } from "../contracts.js";
import { emit, isDir, isNum, log } from "../lib/aws.js";
import { activeWalls, putObservation, putWall, recentObservations } from "../lib/incidents.js";
import { RULES, detectWall, findOverlapping, mergeWall, type Observation } from "./cluster.js";

type In =
  | EventBridgeEvent<"SharpSlowdown", SharpSlowdown>
  | EventBridgeEvent<"HardStopConfirmed", HardStopConfirmed>;

export function toObservation(event: In): Observation | null {
  const d = event.detail as Partial<SharpSlowdown & HardStopConfirmed>;
  if (typeof d.vehicleId !== "string" || !isNum(d.ts) || !isNum(d.chainageM) || !isDir(d.dir)) {
    return null;
  }
  if (event["detail-type"] === "HardStopConfirmed") {
    return {
      vehicleId: d.vehicleId,
      ts: d.ts,
      chainageM: d.chainageM,
      dir: d.dir,
      fromKmh: isNum(d.speedBeforeKmh) ? d.speedBeforeKmh : 0,
      toKmh: 0,
      kind: "hardstop",
    };
  }
  if (!isNum(d.fromKmh) || !isNum(d.toKmh)) return null;
  return {
    vehicleId: d.vehicleId,
    ts: d.ts,
    chainageM: d.chainageM,
    dir: d.dir,
    fromKmh: d.fromKmh,
    toKmh: d.toKmh,
    kind: "slowdown",
  };
}

export async function handler(event: In): Promise<{ wallId?: string; emitted: boolean }> {
  const obs = toObservation(event);
  if (!obs) {
    log("ignored: malformed event", { detailType: event["detail-type"], detail: event.detail });
    return { emitted: false };
  }

  await putObservation(obs);
  const recent = await recentObservations(obs.dir, obs.ts - RULES.windowMs);
  const detected = detectWall(obs, recent);
  if (!detected) {
    log("no fog wall yet", { vehicleId: obs.vehicleId, chainageM: obs.chainageM, dir: obs.dir, nearby: recent.length });
    return { emitted: false };
  }

  const walls = await activeWalls(obs.ts - RULES.activeForMs);
  const existing = findOverlapping(detected, walls, obs.ts);
  const { wall, changed } = mergeWall(detected, existing, obs.ts, () => `fogwall-${randomUUID()}`);
  await putWall(wall);

  if (!changed) {
    log("fog wall unchanged", { wallId: wall.wallId });
    return { wallId: wall.wallId, emitted: false };
  }

  const out: FogWallDetected = {
    wallId: wall.wallId,
    dir: wall.dir,
    chainageStartM: wall.chainageStartM,
    chainageEndM: wall.chainageEndM,
    suggestedKmh: wall.suggestedKmh,
    vehicleCount: wall.vehicleIds.length,
    ts: obs.ts,
  };
  await emit("FogWallDetected", out);
  log(existing ? "fog wall grew" : "fog wall detected", { ...out });
  return { wallId: wall.wallId, emitted: true };
}
