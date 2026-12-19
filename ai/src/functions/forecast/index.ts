/**
 * Part C (Iqra Afreen): scheduled fog forecast feed (every 30 min, disabled until ready).
 *
 * TODO(C):
 * - Sample points along the corridor (fromChainage from @kohra/shared/corridor).
 * - Fetch hourly visibility from Open-Meteo (free, no key).
 * - Group into FogRiskSegment[] and emit FogRiskUpdated (source kohra.ai) on kohra-bus.
 */
import type { ScheduledEvent } from "aws-lambda";
import { corridor } from "@kohra/shared/corridor";

export async function handler(_event: ScheduledEvent): Promise<void> {
  console.log(`forecast stub for ${corridor.name}, ${Math.round(corridor.lengthM / 1000)} km`);
}
