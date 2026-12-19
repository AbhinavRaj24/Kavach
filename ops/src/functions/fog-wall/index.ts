/**
 * Part B (Abhinav Kumar): fog-wall detector.
 * Triggered by SharpSlowdown and HardStopConfirmed on kohra-bus.
 *
 * TODO(B):
 * - Keep recent slowdowns (kohra-incidents or a short-TTL item) per direction.
 * - 3+ vehicles slowing sharply within 500 m, same dir, within 2 min => a fog wall.
 * - Emit FogWallDetected (source kohra.ops) and record it in kohra-incidents.
 */
import type { EventBridgeEvent } from "aws-lambda";
import type { EventDetails } from "@kohra/shared";

type In = EventBridgeEvent<"SharpSlowdown" | "HardStopConfirmed", EventDetails["SharpSlowdown"] | EventDetails["HardStopConfirmed"]>;

export async function handler(event: In): Promise<void> {
  console.log("fog-wall received", event["detail-type"], JSON.stringify(event.detail));
}
