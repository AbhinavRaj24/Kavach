/**
 * Dashboard view of the shared contracts (team plan sections 2 and 3).
 * Mirrors shared/types.ts (owned by Part A). When that file lands, re-export
 * from it here instead and fix any name differences.
 */

export type Dir = 1 | -1;
export type Kind = "car" | "truck" | "bus" | "bike";
export type Risk = "low" | "dense" | "very_dense";

export interface VehiclePos {
  vehicleId: string;
  kind: Kind;
  sim: boolean;
  lat: number;
  lon: number;
  chainageM: number;
  dir: Dir;
  speedKmh: number;
}

export interface PositionsMsg {
  type: "positions";
  ts: number;
  vehicles: VehiclePos[];
}

export interface HardStopConfirmed {
  hazardId: string; vehicleId: string; ts: number; lat: number; lon: number;
  chainageM: number; dir: Dir; speedBeforeKmh: number;
}
export interface SharpSlowdown {
  vehicleId: string; ts: number; chainageM: number; dir: Dir; fromKmh: number; toKmh: number;
}
export interface WarningsSent {
  hazardId: string; recipients: number; p50LatencyMs: number; maxLatencyMs: number;
}
export interface CrashSuspected {
  crashId: string; vehicleId: string; ts: number; lat: number; lon: number;
  chainageM: number; dir: Dir; peakG: number; emergencyEmail?: string;
}
export interface CrashDriverResponded { crashId: string; vehicleId: string; ok: true }
export interface FogWallDetected {
  wallId: string; dir: Dir; chainageStartM: number; chainageEndM: number;
  suggestedKmh: number; vehicleCount: number; ts: number;
}
export interface CrashEscalated { crashId: string; vehicleId: string; lat: number; lon: number; notified: string[] }
export interface FogRiskUpdated {
  validUntil: string | number;
  segments: { dir: Dir; fromM: number; toM: number; visibilityM: number; risk: Risk }[];
}

export type BusEvent =
  | { type: "HardStopConfirmed"; detail: HardStopConfirmed }
  | { type: "SharpSlowdown"; detail: SharpSlowdown }
  | { type: "WarningsSent"; detail: WarningsSent }
  | { type: "CrashSuspected"; detail: CrashSuspected }
  | { type: "CrashDriverResponded"; detail: CrashDriverResponded }
  | { type: "FogWallDetected"; detail: FogWallDetected }
  | { type: "CrashEscalated"; detail: CrashEscalated }
  | { type: "FogRiskUpdated"; detail: FogRiskUpdated };

const KNOWN = new Set([
  "HardStopConfirmed", "SharpSlowdown", "WarningsSent", "CrashSuspected",
  "CrashDriverResponded", "FogWallDetected", "CrashEscalated", "FogRiskUpdated",
]);

/**
 * `{ type: "event", event: KohraEvent }`: the plan doesn't pin down KohraEvent's
 * envelope, so accept the raw EventBridge shape ("detail-type" + detail) and
 * the common camelCase variants.
 */
export function parseBusEvent(e: any): BusEvent | null {
  if (!e || typeof e !== "object") return null;
  const type = e["detail-type"] ?? e.detailType ?? e.name ?? e.type;
  const detail = e.detail ?? e.data;
  if (!KNOWN.has(type) || !detail || typeof detail !== "object") return null;
  return { type, detail } as BusEvent;
}
