/** Sending messages to WebSocket connections: one, a vehicle, or every dashboard. */
import { ApiGatewayManagementApiClient, PostToConnectionCommand, GoneException } from "@aws-sdk/client-apigatewaymanagementapi";
import { DeleteCommand, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { TABLES, type ServerMsg } from "@kohra/shared";
import { ddb } from "./aws";

let api: ApiGatewayManagementApiClient | undefined;
function mgmt() {
  const endpoint = process.env.WS_CALLBACK_URL;
  if (!endpoint) throw new Error("WS_CALLBACK_URL not set");
  return (api ??= new ApiGatewayManagementApiClient({ endpoint }));
}

export interface ConnectionItem {
  connectionId: string;
  role: "pending" | "vehicle" | "simulator" | "dashboard";
  vehicleId?: string;
  ttl: number;
}

/** Send to one connection. Removes the connection if it has gone away. Returns false if gone. */
export async function sendTo(connectionId: string, msg: ServerMsg): Promise<boolean> {
  try {
    await mgmt().send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: Buffer.from(JSON.stringify(msg)) }));
    return true;
  } catch (e) {
    if (e instanceof GoneException || (e as { name?: string }).name === "GoneException") {
      await ddb.send(new DeleteCommand({ TableName: TABLES.connections, Key: { connectionId } }));
      return false;
    }
    throw e;
  }
}

export async function connectionsByRole(role: ConnectionItem["role"]): Promise<ConnectionItem[]> {
  const res = await ddb.send(
    new QueryCommand({ TableName: TABLES.connections, IndexName: "byRole", KeyConditionExpression: "#r = :r", ExpressionAttributeNames: { "#r": "role" }, ExpressionAttributeValues: { ":r": role } }),
  );
  return (res.Items ?? []) as ConnectionItem[];
}

export async function toDashboards(msg: ServerMsg): Promise<void> {
  const dashboards = await connectionsByRole("dashboard");
  await Promise.allSettled(dashboards.map((c) => sendTo(c.connectionId, msg)));
}

/** Send to a vehicle, real or simulated, by looking up its current connection. */
export async function toVehicle(vehicleId: string, msg: ServerMsg): Promise<boolean> {
  const res = await ddb.send(new GetCommand({ TableName: TABLES.vehicles, Key: { vehicleId }, ProjectionExpression: "connectionId" }));
  const connectionId = res.Item?.connectionId as string | undefined;
  return connectionId ? sendTo(connectionId, msg) : false;
}
