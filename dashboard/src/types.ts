/**
 * Dashboard view of the shared contracts. The shapes live in @kohra/shared
 * (owned by Part A); this file only names them for the dashboard.
 */
import type { EventDetails, FogRisk, VehicleKind, VehicleState } from "@kohra/shared";

export type { Dir } from "@kohra/shared";
export type Kind = VehicleKind;
export type Risk = FogRisk;

/** One vehicle as the dashboard draws it. `ts` is the vehicle's last fix (phone clock). */
export type VehiclePos = VehicleState;

export interface PositionsMsg {
  type: "positions";
  ts: number;
  vehicles: VehiclePos[];
}

export type HardStopConfirmed = EventDetails["HardStopConfirmed"];
export type HardBraking = EventDetails["HardBraking"];
export type SharpSlowdown = EventDetails["SharpSlowdown"];
export type WarningsSent = EventDetails["WarningsSent"];
export type CrashSuspected = EventDetails["CrashSuspected"];
export type CrashDriverResponded = EventDetails["CrashDriverResponded"];
export type FogWallDetected = EventDetails["FogWallDetected"];
export type CrashEscalated = EventDetails["CrashEscalated"];
export type FogRiskUpdated = EventDetails["FogRiskUpdated"];

export type BusEvent =
  | { type: "HardStopConfirmed"; detail: HardStopConfirmed }
  | { type: "HardBraking"; detail: HardBraking }
  | { type: "SharpSlowdown"; detail: SharpSlowdown }
  | { type: "WarningsSent"; detail: WarningsSent }
  | { type: "CrashSuspected"; detail: CrashSuspected }
  | { type: "CrashDriverResponded"; detail: CrashDriverResponded }
  | { type: "FogWallDetected"; detail: FogWallDetected }
  | { type: "CrashEscalated"; detail: CrashEscalated }
  | { type: "FogRiskUpdated"; detail: FogRiskUpdated };

const KNOWN = new Set([
  "HardStopConfirmed", "HardBraking", "SharpSlowdown", "WarningsSent", "CrashSuspected",
  "CrashDriverResponded", "FogWallDetected", "CrashEscalated", "FogRiskUpdated",
]);

/**
 * Core sends `{ type: "event", event: KohraEvent }` where KohraEvent is
 * `{ type, source, time, detail }`. The raw EventBridge shape ("detail-type")
 * and camelCase `detailType` are accepted too.
 */
export function parseBusEvent(e: any): BusEvent | null {
  if (!e || typeof e !== "object") return null;
  const type = e["detail-type"] ?? e.detailType ?? e.name ?? e.type;
  const detail = e.detail ?? e.data;
  if (!KNOWN.has(type) || !detail || typeof detail !== "object") return null;
  return { type, detail } as BusEvent;
}
