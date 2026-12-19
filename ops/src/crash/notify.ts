/** Email channels for the crash flow: SNS for the patrol topic, SES for the driver's family. */
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { CrashSuspected } from "../contracts.js";
import { env } from "../lib/aws.js";

const sns = new SNSClient({});
const ses = new SESv2Client({});

export async function notifyPatrol(subject: string, message: string): Promise<void> {
  await sns.send(
    new PublishCommand({
      TopicArn: env("PATROL_TOPIC_ARN"),
      Subject: subject.slice(0, 100),
      Message: message,
    }),
  );
}

/** Returns false (instead of throwing) when family email isn't configured. */
export async function notifyFamily(to: string, subject: string, text: string): Promise<boolean> {
  const from = process.env.ALERTS_FROM_EMAIL;
  if (!from) return false;
  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: from,
      Destination: { ToAddresses: [to] },
      Content: { Simple: { Subject: { Data: subject, Charset: "UTF-8" }, Body: { Text: { Data: text, Charset: "UTF-8" } } } },
    }),
  );
  return true;
}

export function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!user || !domain) return "***";
  return `${user.slice(0, 1)}***@${domain}`;
}

export function describeLocation(c: Pick<CrashSuspected, "lat" | "lon" | "chainageM" | "dir">): string {
  const km = (c.chainageM / 1000).toFixed(1);
  const towards = c.dir === 1 ? "towards Agra" : "towards Greater Noida";
  return (
    `Yamuna Expressway, km ${km} from Greater Noida, ${towards}.\n` +
    `Coordinates: ${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}\n` +
    `Map: https://www.openstreetmap.org/?mlat=${c.lat}&mlon=${c.lon}#map=16/${c.lat}/${c.lon}`
  );
}
