/**
 * Put sample events on the real bus, to test a Lambda that listens to it.
 *
 *   npm run mock:events -- HardStopConfirmed
 *   npm run mock:events -- FogWallDetected --chainage 62000 --dir -1
 *
 * Uses the `kohra` AWS profile unless AWS_PROFILE is set.
 */
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { fromIni } from "@aws-sdk/credential-providers";
import { AWS_PROFILE, AWS_REGION, BUS_NAME, EVENT_SOURCE, type Dir, type EventType } from "../index";
import { sampleDetail } from "./samples";

const [type, ...rest] = process.argv.slice(2) as [EventType | undefined, ...string[]];
if (!type || !(type in EVENT_SOURCE)) {
  console.error(`usage: put-events <${Object.keys(EVENT_SOURCE).join("|")}> [--chainage m] [--dir 1|-1] [--vehicle id]`);
  process.exit(1);
}
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

const detail = sampleDetail(type, {
  chainageM: flag("chainage") ? Number(flag("chainage")) : undefined,
  dir: flag("dir") ? (Number(flag("dir")) as Dir) : undefined,
  vehicleId: flag("vehicle"),
});

const client = new EventBridgeClient({
  region: AWS_REGION,
  credentials: process.env.AWS_ACCESS_KEY_ID ? undefined : fromIni({ profile: process.env.AWS_PROFILE ?? AWS_PROFILE }),
});
const res = await client.send(
  new PutEventsCommand({
    Entries: [{ EventBusName: BUS_NAME, Source: EVENT_SOURCE[type].split("|")[0], DetailType: type, Detail: JSON.stringify(detail) }],
  }),
);
console.log(res.FailedEntryCount ? res.Entries : `sent ${type}`, JSON.stringify(detail, null, 2));
