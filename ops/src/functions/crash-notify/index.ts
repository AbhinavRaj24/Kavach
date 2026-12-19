/**
 * Part B (Abhinav Kumar): crash flow entry point.
 * Triggered by CrashSuspected on kohra-bus.
 *
 * TODO(B): replace this with a Step Functions state machine:
 *   1. Put SendToVehicle { crash_check } on kohra-bus (source kohra.ops)
 *   2. Wait RULES.crashCheckWaitMs
 *   3. If no CrashDriverResponded for this crashId: SNS email to family + patrol,
 *      then emit CrashEscalated. Record every step in kohra-incidents.
 * Use email, not SMS (SMS to Indian numbers needs DLT registration).
 */
import type { EventBridgeEvent } from "aws-lambda";
import type { EventDetails } from "@kohra/shared";

export async function handler(event: EventBridgeEvent<"CrashSuspected", EventDetails["CrashSuspected"]>): Promise<void> {
  console.log("crash-notify received", JSON.stringify(event.detail));
}
