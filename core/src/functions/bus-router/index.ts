/**
 * Every event on kohra-bus lands here.
 * - Forwards it to every dashboard connection.
 * - SendToVehicle: delivers the message to that vehicle.
 * - FogWallDetected: becomes a hazard; traffic up to 3 km behind the wall is warned.
 * - CrashEscalated: tells the crashed vehicle that help has been notified.
 * - FogRiskUpdated: stored as the fog risk in force; position fixes then switch fog mode.
 */
import type { EventBridgeEvent } from "aws-lambda";
import type { EventDetails, EventType, KohraEvent } from "@kohra/shared";
import { fromChainage } from "@kohra/shared/corridor";
import { toDashboards, toVehicle } from "../../lib/clients";
import { createHazard } from "../../lib/engine";
import { saveFogRisk } from "../../lib/fog";

export async function handler(event: EventBridgeEvent<EventType, EventDetails[EventType]>): Promise<void> {
  const receivedAt = Date.now();
  const kohraEvent = { type: event["detail-type"], source: event.source, time: event.time, detail: event.detail } as KohraEvent;

  const tasks: Promise<unknown>[] = [];
  if (kohraEvent.type !== "SendToVehicle") tasks.push(toDashboards({ type: "event", event: kohraEvent }));

  switch (kohraEvent.type) {
    case "SendToVehicle":
      tasks.push(toVehicle(kohraEvent.detail.vehicleId, kohraEvent.detail.message));
      break;
    case "CrashEscalated": {
      const c = kohraEvent.detail;
      tasks.push(toVehicle(c.vehicleId, { type: "help_notified", vehicleId: c.vehicleId, crashId: c.crashId, notified: c.notified }));
      break;
    }
    case "FogWallDetected": {
      const w = kohraEvent.detail;
      // The edge approaching traffic meets first: the lower chainage for dir +1, the higher for dir -1.
      const entry = w.dir === 1 ? Math.min(w.chainageStartM, w.chainageEndM) : Math.max(w.chainageStartM, w.chainageEndM);
      const p = fromChainage(entry);
      tasks.push(
        createHazard({ hazardId: w.wallId, hazard: "fog_wall", dir: w.dir, chainageM: entry, lat: p.lat, lon: p.lon, suggestedKmh: w.suggestedKmh, sourceTs: w.ts, receivedAt }),
      );
      break;
    }
    case "FogRiskUpdated":
      tasks.push(saveFogRisk(kohraEvent.detail));
      break;
  }
  const results = await Promise.allSettled(tasks);
  for (const r of results) if (r.status === "rejected") console.error(r.reason);
}
