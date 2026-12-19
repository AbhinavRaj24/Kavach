/**
 * Crash flow, step 1 (called by Step Functions with .waitForTaskToken).
 *
 * Records the suspected crash, stores the task token, and asks Part A to send
 * the "Are you OK?" check to the phone. Step Functions then waits up to 20 s
 * for driver-responded.ts to hand the token back; if it doesn't, it escalates.
 */
import type { CrashSuspected, SendToVehicle } from "../contracts.js";
import { emit, log } from "../lib/aws.js";
import { addCrashStep, putCrash, step } from "../lib/incidents.js";

export interface AskDriverInput {
  taskToken: string;
  executionArn: string;
  crash: CrashSuspected;
}

export async function handler(input: AskDriverInput): Promise<void> {
  const c = input.crash;
  if (!c?.crashId || !c.vehicleId) throw new Error("BadCrashEvent: crashId and vehicleId are required");

  await putCrash({
    incidentId: c.crashId,
    ts: c.ts,
    vehicleId: c.vehicleId,
    lat: c.lat,
    lon: c.lon,
    chainageM: c.chainageM,
    dir: c.dir,
    peakG: c.peakG,
    emergencyEmail: c.emergencyEmail,
    executionArn: input.executionArn,
    taskToken: input.taskToken,
    status: "awaiting_driver",
    steps: [step("crash_suspected", `peak ${c.peakG} g`)],
  });

  const msg: SendToVehicle = { vehicleId: c.vehicleId, message: { type: "crash_check", vehicleId: c.vehicleId, crashId: c.crashId } };
  await emit("SendToVehicle", msg);
  await addCrashStep(c.crashId, step("crash_check_sent"), "awaiting_driver");

  log("crash check sent; waiting for the driver", { crashId: c.crashId, vehicleId: c.vehicleId });
}
