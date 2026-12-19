/**
 * The one WebSocket handler: $connect, $disconnect and $default (dispatches on `action`).
 * Warning engine (who is behind, distance steps) is the next Part A task: see TODO(A) below.
 */
import type { APIGatewayProxyWebsocketEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { DeleteCommand, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { RULES, TABLES, type ClientMsg, type Dir, type PositionFix, type ServerMsg, type VehicleState } from "@kohra/shared";
import { dirFromHeading, dirFromMovement, nearTollPlaza, toChainage } from "@kohra/shared/corridor";
import { ddb, emit, ttlIn } from "../../lib/aws";
import { sendTo, toDashboards, type ConnectionItem } from "../../lib/clients";

const ok: APIGatewayProxyResultV2 = { statusCode: 200 };

export async function handler(event: APIGatewayProxyWebsocketEventV2): Promise<APIGatewayProxyResultV2> {
  const { connectionId, routeKey } = event.requestContext;

  if (routeKey === "$connect") {
    await ddb.send(new PutCommand({ TableName: TABLES.connections, Item: { connectionId, role: "pending", ttl: ttlIn(6 * 3600) } satisfies ConnectionItem }));
    return ok;
  }
  if (routeKey === "$disconnect") {
    await ddb.send(new DeleteCommand({ TableName: TABLES.connections, Key: { connectionId } }));
    return ok;
  }

  let msg: ClientMsg;
  try {
    msg = JSON.parse(event.body ?? "");
  } catch {
    await reply(connectionId, { type: "error", message: "invalid JSON" });
    return ok;
  }

  switch (msg.action) {
    case "join": {
      await ddb.send(
        new PutCommand({ TableName: TABLES.connections, Item: { connectionId, role: msg.role, vehicleId: msg.vehicleId, ttl: ttlIn(6 * 3600) } satisfies ConnectionItem }),
      );
      if (msg.role === "vehicle" && msg.vehicleId) {
        await ddb.send(
          new UpdateCommand({
            TableName: TABLES.vehicles,
            Key: { vehicleId: msg.vehicleId },
            UpdateExpression: "SET connectionId = :c, kind = :k, lang = :l, emergencyEmail = :e, sim = :s, #ttl = :t",
            ExpressionAttributeNames: { "#ttl": "ttl" },
            ExpressionAttributeValues: { ":c": connectionId, ":k": msg.kind ?? "car", ":l": msg.lang ?? "hi", ":e": msg.emergencyEmail ?? null, ":s": false, ":t": ttlIn(1800) },
          }),
        );
      }
      await reply(connectionId, { type: "joined", role: msg.role, vehicleId: msg.vehicleId, serverTs: Date.now() });
      break;
    }

    case "ping":
      await reply(connectionId, { type: "pong", ts: msg.ts, serverTs: Date.now() });
      break;

    case "pos": {
      const state = await savePosition(msg, connectionId, false);
      if (state) await toDashboards({ type: "positions", ts: Date.now(), vehicles: [state] });
      // TODO(A): check active hazards ahead of this vehicle and send the next distance-step warning.
      break;
    }

    case "pos_batch": {
      const states = (await Promise.all(msg.items.map((f) => savePosition(f, connectionId, true)))).filter((s): s is VehicleState => !!s);
      if (states.length) await toDashboards({ type: "positions", ts: Date.now(), vehicles: states });
      // TODO(A): hazard checks for simulated vehicles.
      break;
    }

    case "hardstop": {
      const { chainageM, offsetM } = toChainage(msg.lat, msg.lon);
      if (offsetM > RULES.maxOffsetM || nearTollPlaza(chainageM, RULES.tollExclusionM) || msg.speedBeforeKmh < RULES.hardStopMinSpeedKmh) {
        console.log("hardstop rejected", { vehicleId: msg.vehicleId, chainageM, offsetM, speedBeforeKmh: msg.speedBeforeKmh });
        break;
      }
      const dir = await knownDir(msg.vehicleId);
      const hazardId = `hz-${msg.vehicleId}-${msg.ts}`;
      // TODO(A): store the hazard in kohra-hazards and fan warnings out to vehicles behind it.
      await emit("HardStopConfirmed", { hazardId, vehicleId: msg.vehicleId, ts: msg.ts, lat: msg.lat, lon: msg.lon, chainageM, dir, speedBeforeKmh: msg.speedBeforeKmh });
      break;
    }

    case "crash": {
      if (msg.peakG < RULES.crashPeakG) break;
      const { chainageM } = toChainage(msg.lat, msg.lon);
      const v = await ddb.send(new GetCommand({ TableName: TABLES.vehicles, Key: { vehicleId: msg.vehicleId } }));
      await emit("CrashSuspected", {
        crashId: `cr-${msg.vehicleId}-${msg.ts}`,
        vehicleId: msg.vehicleId,
        ts: msg.ts,
        lat: msg.lat,
        lon: msg.lon,
        chainageM,
        dir: (v.Item?.dir as Dir | undefined) ?? 1,
        peakG: msg.peakG,
        emergencyEmail: (v.Item?.emergencyEmail as string | null | undefined) ?? undefined,
      });
      break;
    }

    case "crash_ok":
      await emit("CrashDriverResponded", { crashId: msg.crashId, vehicleId: msg.vehicleId, ok: true });
      break;

    case "ack":
      // TODO(A): record delivery latency (receivedTs - sourceTs) per hazard, emit WarningsSent.
      console.log("ack", msg);
      break;

    default:
      await reply(connectionId, { type: "error", message: `unknown action ${(msg as { action?: string }).action}` });
  }
  return ok;
}

async function reply(connectionId: string, msg: ServerMsg) {
  await sendTo(connectionId, msg);
}

async function knownDir(vehicleId: string): Promise<Dir> {
  const v = await ddb.send(new GetCommand({ TableName: TABLES.vehicles, Key: { vehicleId }, ProjectionExpression: "dir" }));
  return (v.Item?.dir as Dir | undefined) ?? 1;
}

/** Store a position fix. Returns the vehicle state, or undefined if it is off the corridor. */
async function savePosition(f: PositionFix, connectionId: string, sim: boolean): Promise<VehicleState | undefined> {
  const { chainageM, offsetM } = toChainage(f.lat, f.lon);
  if (offsetM > RULES.maxOffsetM) return undefined;

  const prev = (await ddb.send(new GetCommand({ TableName: TABLES.vehicles, Key: { vehicleId: f.vehicleId } }))).Item;
  const dir: Dir =
    (f.heading !== undefined && f.speedKmh > 5 ? dirFromHeading(chainageM, f.heading) : undefined) ??
    (prev?.chainageM !== undefined ? dirFromMovement(prev.chainageM as number, chainageM) : undefined) ??
    (prev?.dir as Dir | undefined) ??
    1;

  const state: VehicleState = {
    vehicleId: f.vehicleId,
    kind: f.kind ?? (prev?.kind as VehicleState["kind"] | undefined) ?? "car",
    sim,
    lat: f.lat,
    lon: f.lon,
    chainageM: Math.round(chainageM),
    dir,
    speedKmh: f.speedKmh,
    ts: f.ts,
  };
  await ddb.send(
    new PutCommand({
      TableName: TABLES.vehicles,
      Item: { ...prev, ...state, connectionId, prevSpeedKmh: prev?.speedKmh, prevTs: prev?.ts, ttl: ttlIn(1800) },
    }),
  );
  return state;
}
