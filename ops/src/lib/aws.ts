/** Shared AWS clients and small helpers for Part B's Lambdas. */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { SOURCE_OPS, type DetailType } from "../contracts.js";

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
export const eventBridge = new EventBridgeClient({});

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

/** Put one event on the kohra bus with source kohra.ops. Throws if EventBridge rejects it. */
export async function emit(detailType: DetailType, detail: object): Promise<void> {
  const out = await eventBridge.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: env("EVENT_BUS_NAME"),
          Source: SOURCE_OPS,
          DetailType: detailType,
          Detail: JSON.stringify(detail),
        },
      ],
    }),
  );
  if (out.FailedEntryCount) {
    const e = out.Entries?.[0];
    throw new Error(`PutEvents failed for ${detailType}: ${e?.ErrorCode} ${e?.ErrorMessage}`);
  }
}

/** One structured log line, easy to read in CloudWatch during the demo. */
export function log(msg: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ msg, ...data }));
}

export function isDir(v: unknown): v is 1 | -1 {
  return v === 1 || v === -1;
}

export function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
