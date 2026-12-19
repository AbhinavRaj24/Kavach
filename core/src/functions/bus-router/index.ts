/**
 * Every event on kohra-bus lands here.
 * - Forwards it to every dashboard connection.
 * - SendToVehicle: delivers the message to that vehicle.
 * - FogWallDetected: TODO(A) warn traffic up to 3 km behind the wall.
 */
import type { EventBridgeEvent } from "aws-lambda";
import type { EventDetails, EventType, KohraEvent } from "@kohra/shared";
import { toDashboards, toVehicle } from "../../lib/clients";

export async function handler(event: EventBridgeEvent<EventType, EventDetails[EventType]>): Promise<void> {
  const kohraEvent = { type: event["detail-type"], source: event.source, time: event.time, detail: event.detail } as KohraEvent;

  const tasks: Promise<unknown>[] = [];
  if (kohraEvent.type !== "SendToVehicle") tasks.push(toDashboards({ type: "event", event: kohraEvent }));

  switch (kohraEvent.type) {
    case "SendToVehicle":
      tasks.push(toVehicle(kohraEvent.detail.vehicleId, kohraEvent.detail.message));
      break;
    case "FogWallDetected":
      // TODO(A): store as a hazard and warn vehicles in upstreamRange(chainageEndM, dir, RULES.fogWallWarnRangeM).
      break;
  }
  await Promise.all(tasks);
}
