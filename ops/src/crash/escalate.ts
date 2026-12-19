/**
 * Crash flow, final step when the driver hasn't answered in 20 s (or asking failed).
 * Notifies the patrol (SNS) and the family (SES), records it, emits CrashEscalated.
 */
import type { CrashEscalated, CrashSuspected } from "../contracts.js";
import { emit, log } from "../lib/aws.js";
import { addCrashStep, step } from "../lib/incidents.js";
import { describeLocation, maskEmail, notifyFamily, notifyPatrol } from "./notify.js";

export interface EscalateInput {
  crash: CrashSuspected;
  reason?: string;
}

export async function handler(input: EscalateInput): Promise<{ notified: string[] }> {
  const c = input.crash;
  const when = new Date(c.ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  const where = describeLocation(c);
  const notified: string[] = [];
  const failures: string[] = [];

  try {
    await notifyPatrol(
      "Kohra Kavach: possible crash, driver not responding",
      `A possible crash was detected at ${when} IST (peak ${c.peakG} g).\n` +
        `The driver did not answer the "Are you OK?" check within 20 seconds.\n\n` +
        `${where}\n\nVehicle: ${c.vehicleId}\nCrash ID: ${c.crashId}`,
    );
    notified.push("patrol");
  } catch (e) {
    failures.push(`patrol: ${String(e)}`);
  }

  if (c.emergencyEmail) {
    try {
      const sent = await notifyFamily(
        c.emergencyEmail,
        "Kohra Kavach: please check on your family member",
        `Kohra Kavach detected a possible crash at ${when} IST and the driver has not responded.\n` +
          `Highway patrol has been alerted.\n\n${where}\n\n` +
          `कोहरा कवच ने संभावित दुर्घटना का पता लगाया है और ड्राइवर ने जवाब नहीं दिया है। हाईवे पेट्रोल को सूचित कर दिया गया है।\n\n` +
          `In an emergency, call 112.`,
      );
      if (sent) notified.push(`family ${maskEmail(c.emergencyEmail)}`);
      else failures.push("family: ALERTS_FROM_EMAIL not configured");
    } catch (e) {
      failures.push(`family: ${String(e)}`);
    }
  }

  await addCrashStep(
    c.crashId,
    step("escalated", input.reason ? `reason: ${input.reason}` : undefined),
    "escalated",
    { notified, notifyFailures: failures },
    true,
  );

  if (notified.length === 0) {
    log("escalation could not notify anyone", { crashId: c.crashId, failures });
    throw new Error(`EscalationFailed: ${failures.join("; ")}`);
  }

  const out: CrashEscalated = { crashId: c.crashId, vehicleId: c.vehicleId, lat: c.lat, lon: c.lon, notified };
  await emit("CrashEscalated", out);
  log("crash escalated", { ...out, failures });
  return { notified };
}
