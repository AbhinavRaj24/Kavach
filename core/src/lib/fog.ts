/**
 * Fog mode. The forecast job (Part C) emits FogRiskUpdated every 30 minutes; the bus router
 * stores it here. On each position fix, a vehicle inside a dense or very dense stretch for its
 * direction gets fog_mode on, and fog_mode off when it leaves (or the forecast clears).
 */
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { FOG, TABLES, type Dir, type EventDetails, type FogModeMsg, type FogRiskSegment } from "@kohra/shared";
import { ddb } from "./aws";

export type FogRisk = EventDetails["FogRiskUpdated"] & { updatedAt: number };

const KEY = { id: "current" };
const CACHE_MS = 10_000;
let cache: { at: number; risk?: FogRisk } | undefined;

export async function saveFogRisk(detail: EventDetails["FogRiskUpdated"]): Promise<void> {
  const item = { ...KEY, ...detail, updatedAt: Date.now(), ttl: Math.floor(detail.validUntil / 1000) + 3600 };
  await ddb.send(new PutCommand({ TableName: TABLES.fogRisk, Item: item }));
}

/** The fog risk in force, or undefined if none or expired. Cached briefly per Lambda instance. */
export async function currentFogRisk(): Promise<FogRisk | undefined> {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const res = await ddb.send(new GetCommand({ TableName: TABLES.fogRisk, Key: KEY }));
    cache = { at: Date.now(), risk: res.Item as FogRisk | undefined };
  }
  return cache.risk && cache.risk.validUntil > Date.now() ? cache.risk : undefined;
}

/** The dense or very dense stretch a vehicle is in, if any. */
export function denseFogAt(risk: FogRisk | undefined, dir: Dir, chainageM: number): FogRiskSegment | undefined {
  return risk?.segments.find((s) => s.dir === dir && s.risk !== "low" && s.fromM <= chainageM && chainageM < s.toM);
}

/** Identifies a stretch, so a vehicle is told again only when it moves to a different one. */
export const fogKey = (s: FogRiskSegment | undefined) => (s ? `${s.fromM}-${s.toM}-${s.risk}` : undefined);

export function fogModeMsg(vehicleId: string, s: FogRiskSegment | undefined): FogModeMsg {
  if (!s) return { type: "fog_mode", vehicleId, on: false, reason: "Leaving the fog forecast stretch" };
  const km = (m: number) => Math.round(m / 1000);
  const suggestedKmh = s.risk === "very_dense" ? FOG.veryDenseKmh : FOG.denseKmh;
  return {
    type: "fog_mode",
    vehicleId,
    on: true,
    reason: `${s.risk === "very_dense" ? "Very dense" : "Dense"} fog forecast km ${km(s.fromM)}-${km(s.toM)}, visibility about ${s.visibilityM} m`,
    fromM: s.fromM,
    toM: s.toM,
    visibilityM: s.visibilityM,
    risk: s.risk,
    suggestedKmh,
  };
}
