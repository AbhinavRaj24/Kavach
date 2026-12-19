/** Crash flow helper: record a step (for example "driver_ok") from Step Functions. */
import { log } from "../lib/aws.js";
import { addCrashStep, step } from "../lib/incidents.js";

export interface RecordStepInput {
  crashId: string;
  step: string;
  status: string;
}

export async function handler(input: RecordStepInput): Promise<void> {
  await addCrashStep(input.crashId, step(input.step), input.status, {}, true);
  log("crash step recorded", { ...input });
}
