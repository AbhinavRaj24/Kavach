/**
 * Part B's view of the shared contracts in the team plan (sections 2 and 3).
 *
 * These mirror `shared/types.ts`, which Part A owns. When Part A publishes
 * that file, replace the body of this file with:
 *   export * from "../../shared/types";
 * and fix any name differences. Do not add new events or fields here:
 * ask Part A to change `shared/` instead.
 */

export type Dir = 1 | -1;

/** Event bus sources. */
export const SOURCE_CORE = "kohra.core";
export const SOURCE_OPS = "kohra.ops";

/* ---------- Events Part B consumes (emitted by A) ---------- */

export interface HardStopConfirmed {
  hazardId: string;
  vehicleId: string;
  ts: number;
  lat: number;
  lon: number;
  chainageM: number;
  dir: Dir;
  speedBeforeKmh: number;
}

export interface SharpSlowdown {
  vehicleId: string;
  ts: number;
  chainageM: number;
  dir: Dir;
  fromKmh: number;
  toKmh: number;
}

export interface CrashSuspected {
  crashId: string;
  vehicleId: string;
  ts: number;
  lat: number;
  lon: number;
  chainageM: number;
  dir: Dir;
  peakG: number;
  emergencyEmail?: string;
}

export interface CrashDriverResponded {
  crashId: string;
  vehicleId: string;
  ok: true;
}

/* ---------- Events Part B emits ---------- */

/**
 * chainageStartM <= chainageEndM always (plain numeric order, not direction
 * of travel). Traffic in dir +1 enters the wall at chainageStartM; traffic in
 * dir -1 enters it at chainageEndM. Confirmed with Part A: see DEPLOY.md.
 */
export interface FogWallDetected {
  wallId: string;
  dir: Dir;
  chainageStartM: number;
  chainageEndM: number;
  suggestedKmh: 30 | 40;
  vehicleCount: number;
  ts: number;
}

export interface CrashEscalated {
  crashId: string;
  vehicleId: string;
  lat: number;
  lon: number;
  notified: string[];
}

/** Server-to-vehicle message that B asks A to deliver. */
export interface CrashCheckMessage {
  type: "crash_check";
  crashId: string;
}

export interface SendToVehicle {
  vehicleId: string;
  message: CrashCheckMessage;
}

export type DetailType =
  | "HardStopConfirmed"
  | "SharpSlowdown"
  | "CrashSuspected"
  | "CrashDriverResponded"
  | "FogWallDetected"
  | "CrashEscalated"
  | "SendToVehicle";
