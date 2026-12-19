/**
 * Part B's names for the shared contracts. The shapes live in @kohra/shared
 * (owned by Part A): ask Part A to change shared/ instead of adding fields here.
 */
import type { CrashCheckMsg, EventDetails, EventType } from "@kohra/shared";

export type { Dir } from "@kohra/shared";

/** Event bus sources. */
export const SOURCE_CORE = "kohra.core";
export const SOURCE_OPS = "kohra.ops";

/* Events Part B consumes (emitted by A) */
export type HardStopConfirmed = EventDetails["HardStopConfirmed"];
export type SharpSlowdown = EventDetails["SharpSlowdown"];
export type CrashSuspected = EventDetails["CrashSuspected"];
export type CrashDriverResponded = EventDetails["CrashDriverResponded"];

/*
 * Events Part B emits.
 * FogWallDetected: chainageStartM <= chainageEndM always (numeric order). Traffic in
 * dir +1 enters the wall at chainageStartM, dir -1 at chainageEndM; core's bus-router
 * warns from the entry edge.
 */
export type FogWallDetected = EventDetails["FogWallDetected"];
export type CrashEscalated = EventDetails["CrashEscalated"];

/** Server-to-vehicle message that B asks A to deliver. */
export type CrashCheckMessage = CrashCheckMsg;
export type SendToVehicle = EventDetails["SendToVehicle"];

export type DetailType = EventType;
