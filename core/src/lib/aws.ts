import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { BUS_NAME, EVENT_SOURCE, type EventDetails, type EventType } from "@kohra/shared";

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

const eb = new EventBridgeClient({});

/** Put one typed event on kohra-bus (source kohra.core). */
export async function emit<K extends EventType>(type: K, detail: EventDetails[K]): Promise<void> {
  const source = EVENT_SOURCE[type];
  if (source !== "kohra.core") throw new Error(`core may not emit ${type}`);
  await eb.send(new PutEventsCommand({ Entries: [{ EventBusName: BUS_NAME, Source: source, DetailType: type, Detail: JSON.stringify(detail) }] }));
}

export const ttlIn = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;
