/**
 * Triggered by CrashDriverResponded (driver tapped "I'm OK").
 * Hands the task token back to Step Functions so the flow stops without escalating.
 * If the answer comes after escalation, sends the patrol a follow-up.
 */
import type { EventBridgeEvent } from "aws-lambda";
import { SFNClient, SendTaskSuccessCommand } from "@aws-sdk/client-sfn";
import type { CrashDriverResponded } from "../contracts.js";
import { log } from "../lib/aws.js";
import { addCrashStep, getIncident, step } from "../lib/incidents.js";
import { notifyPatrol } from "./notify.js";

const sfn = new SFNClient({});

export async function handler(
  event: EventBridgeEvent<"CrashDriverResponded", CrashDriverResponded>,
): Promise<{ result: string }> {
  const { crashId, vehicleId } = event.detail ?? ({} as CrashDriverResponded);
  if (!crashId) return { result: "ignored: no crashId" };

  const crash = await getIncident(crashId);
  if (!crash) {
    log("driver responded for an unknown crash", { crashId, vehicleId });
    return { result: "unknown crash" };
  }

  if (crash.status === "awaiting_driver" && crash.taskToken) {
    try {
      await sfn.send(
        new SendTaskSuccessCommand({
          taskToken: crash.taskToken,
          output: JSON.stringify({ ok: true, respondedAt: new Date().toISOString() }),
        }),
      );
      log("driver is OK; crash flow stopped", { crashId });
      return { result: "driver ok" };
    } catch (err: any) {
      // TaskTimedOut / TaskDoesNotExist: the 20 s window already closed.
      log("driver answered after the window closed", { crashId, error: err?.name });
    }
  }

  const wasEscalated = crash.status === "escalated";
  await addCrashStep(crashId, step("driver_responded_late"), wasEscalated ? "escalated_driver_ok" : crash.status);
  if (wasEscalated) {
    await notifyPatrol(
      "Kohra Kavach update: driver says they are OK",
      `Update on crash ${crashId}: the driver of vehicle ${vehicleId} has now tapped "I'm OK".\n` +
        `Please confirm on arrival.`,
    ).catch((e) => log("follow-up to patrol failed", { error: String(e) }));
  }
  return { result: "late" };
}
