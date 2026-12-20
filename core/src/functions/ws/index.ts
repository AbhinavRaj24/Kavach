/**
 * The one WebSocket handler: $connect, $disconnect and $default (dispatches on `action`).
 * Warning logic lives in ../../lib/engine.ts.
 */
import type { APIGatewayProxyWebsocketEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { DeleteCommand, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { RULES, TABLES, type ClientMsg, type Dir, type PositionFix, type ServerMsg, type VehicleState } from "@kohra/shared";
import { dirFromHeading, dirFromMovement, nearTollPlaza, toChainage } from "@kohra/shared/corridor";
import { ddb, emit, ttlIn } from "../../lib/aws";
import { sendTo, toDashboards, type ConnectionItem } from "../../lib/clients";
import { clearVehicleHazards, createHazard, duplicateNear, onAck, onPositions } from "../../lib/engine";
import { currentFogRisk, denseFogAt, fogKey, fogModeMsg } from "../../lib/fog";

const ok: APIGatewayProxyResultV2 = { statusCode: 200 };

export async function handler(event: APIGatewayProxyWebsocketEventV2): Promise<APIGatewayProxyResultV2> {
  const receivedAt = Date.now();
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
            // REMOVE fogKey: a (re)joining phone is told about fog mode again on its next fix.
            UpdateExpression: "SET connectionId = :c, kind = :k, lang = :l, emergencyEmail = :e, sim = :s, #ttl = :t REMOVE fogKey",
            ExpressionAttributeNames: { "#ttl": "ttl" },
            ExpressionAttributeValues: { ":c": connectionId, ":k": msg.kind ?? "car", ":l": msg.lang ?? "hi", ":e": msg.emergencyEmail ?? null, ":s": false, ":t": ttlIn(1800) },
          }),
        );
      }
      await reply(connectionId, { type: "joined", role: msg.role, vehicleId: msg.vehicleId, serverTs: Date.now() });
      if (msg.role === "dashboard") {
        // The forecast runs every 30 min: hand a new dashboard the one in force now.
        const risk = await currentFogRisk();
        if (risk) {
          const detail = { validUntil: risk.validUntil, segments: risk.segments };
          await reply(connectionId, { type: "event", event: { type: "FogRiskUpdated", source: "kohra.ai", time: new Date(risk.updatedAt).toISOString(), detail } });
        }
      }
      break;
    }

    case "ping":
      await reply(connectionId, { type: "pong", ts: msg.ts, serverTs: Date.now() });
      break;

    case "pos": {
      const state = await savePosition(msg, connectionId, false);
      if (state) await Promise.all([onPositions([state], connectionId), toDashboards({ type: "positions", ts: Date.now(), vehicles: [state] })]);
      break;
    }

    case "pos_batch": {
      const states = (await Promise.all(msg.items.map((f) => savePosition(f, connectionId, true)))).filter((s): s is VehicleState => !!s);
      if (states.length) await Promise.all([onPositions(states, connectionId), toDashboards({ type: "positions", ts: Date.now(), vehicles: states })]);
      break;
    }

    case "hardstop": {
      const { chainageM, offsetM } = toChainage(msg.lat, msg.lon);
      const reason =
        offsetM > RULES.maxOffsetM ? "off corridor" :
        nearTollPlaza(chainageM, RULES.tollExclusionM) ? "near toll plaza" :
        msg.speedBeforeKmh < RULES.hardStopMinSpeedKmh ? "too slow before stop" :
        (await duplicateNear(msg.vehicleId, "stopped_vehicle", chainageM)) ? "duplicate" : undefined;
      if (reason) {
        console.log(JSON.stringify({ msg: "hardstop rejected", reason, vehicleId: msg.vehicleId, chainageM: Math.round(chainageM), offsetM: Math.round(offsetM) }));
        break;
      }
      const dir = await knownDir(msg.vehicleId);
      const hazardId = `stop-${msg.vehicleId}-${msg.ts}`;
      // Warn first, announce second: the fan-out is the latency-critical path.
      await createHazard({ hazardId, hazard: "stopped_vehicle", dir, chainageM, lat: msg.lat, lon: msg.lon, vehicleId: msg.vehicleId, sourceTs: msg.ts, receivedAt });
      // Stage 1 -> stage 2: the "braking ahead" from this vehicle is superseded by "vehicle stopped".
      await clearVehicleHazards(msg.vehicleId, "hard_braking");
      await emit("HardStopConfirmed", { hazardId, vehicleId: msg.vehicleId, ts: msg.ts, lat: msg.lat, lon: msg.lon, chainageM, dir, speedBeforeKmh: msg.speedBeforeKmh });
      break;
    }

    case "braking": {
      const { chainageM, offsetM } = toChainage(msg.lat, msg.lon);
      const reason =
        offsetM > RULES.maxOffsetM ? "off corridor" :
        nearTollPlaza(chainageM, RULES.brakingTollExclusionM) ? "near toll plaza" :
        msg.speedBeforeKmh < RULES.brakingMinSpeedKmh ? "too slow" :
        msg.decelMs2 < RULES.brakingDecelMs2 ? "too gentle" :
        (await duplicateNear(msg.vehicleId, "hard_braking", chainageM)) ? "duplicate" : undefined;
      if (reason) {
        console.log(JSON.stringify({ msg: "braking rejected", reason, vehicleId: msg.vehicleId, chainageM: Math.round(chainageM) }));
        break;
      }
      const dir = await knownDir(msg.vehicleId);
      const hazardId = `brake-${msg.vehicleId}-${msg.ts}`;
      const { level = "soft" } = await createHazard({ hazardId, hazard: "hard_braking", dir, chainageM, lat: msg.lat, lon: msg.lon, vehicleId: msg.vehicleId, decelMs2: msg.decelMs2, sourceTs: msg.ts, receivedAt });
      await emit("HardBraking", { hazardId, vehicleId: msg.vehicleId, ts: msg.ts, lat: msg.lat, lon: msg.lon, chainageM, dir, decelMs2: msg.decelMs2, level });
      break;
    }

    case "crash": {
      if (msg.peakG < RULES.crashPeakG) break;
      const { chainageM, offsetM } = toChainage(msg.lat, msg.lon);
      const v = (await ddb.send(new GetCommand({ TableName: TABLES.vehicles, Key: { vehicleId: msg.vehicleId } }))).Item;
      const dir = (v?.dir as Dir | undefined) ?? 1;
      const crashId = `crash-${msg.vehicleId}-${msg.ts}`;
      if (offsetM <= RULES.maxOffsetM) {
        await createHazard({ hazardId: crashId, hazard: "crash", dir, chainageM, lat: msg.lat, lon: msg.lon, vehicleId: msg.vehicleId, sourceTs: msg.ts, receivedAt });
      }
      await emit("CrashSuspected", {
        crashId,
        vehicleId: msg.vehicleId,
        ts: msg.ts,
        lat: msg.lat,
        lon: msg.lon,
        chainageM,
        dir,
        peakG: msg.peakG,
        emergencyEmail: (v?.emergencyEmail as string | null | undefined) ?? undefined,
      });
      break;
    }

    case "crash_ok":
      await emit("CrashDriverResponded", { crashId: msg.crashId, vehicleId: msg.vehicleId, ok: true });
      break;

    case "ack":
      await onAck(msg.warningId, receivedAt);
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

/** Window over which a speed drop counts as one sharp slowdown. */
const SLOWDOWN_WINDOW_MS = 8000;
/** Don't report the same vehicle slowing down more often than this. */
const SLOWDOWN_COOLDOWN_MS = 30_000;

/**
 * Store a position fix, and emit SharpSlowdown when the vehicle's speed has dropped by
 * RULES.sharpSlowdownDropKmh within the last few seconds. Returns undefined if off the corridor.
 */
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

  // Recent peak speed, for slowdown detection.
  let peakKmh = (prev?.peakKmh as number | undefined) ?? f.speedKmh;
  let peakTs = (prev?.peakTs as number | undefined) ?? f.ts;
  if (f.speedKmh >= peakKmh || f.ts - peakTs > SLOWDOWN_WINDOW_MS) {
    peakKmh = f.speedKmh;
    peakTs = f.ts;
  }
  let lastSlowdownTs = prev?.lastSlowdownTs as number | undefined;
  const slowed = peakKmh - f.speedKmh >= RULES.sharpSlowdownDropKmh && (!lastSlowdownTs || f.ts - lastSlowdownTs > SLOWDOWN_COOLDOWN_MS);
  if (slowed) lastSlowdownTs = f.ts;

  // Fog mode (phones only): tell the vehicle when it enters, leaves or changes a dense-fog stretch.
  const prevFog = prev?.fogKey as string | undefined;
  const fog = sim ? undefined : denseFogAt(await currentFogRisk(), dir, chainageM);
  const nextFog = fogKey(fog);

  await ddb.send(
    new PutCommand({
      TableName: TABLES.vehicles,
      Item: { ...prev, ...state, connectionId, seenAt: Date.now(), peakKmh, peakTs, lastSlowdownTs, fogKey: nextFog, ttl: ttlIn(1800) },
    }),
  );
  if (!sim && nextFog !== prevFog) await sendTo(connectionId, fogModeMsg(f.vehicleId, fog));

  if (slowed && !nearTollPlaza(chainageM, RULES.tollExclusionM)) {
    await emit("SharpSlowdown", { vehicleId: f.vehicleId, ts: f.ts, lat: f.lat, lon: f.lon, chainageM: state.chainageM, dir, fromKmh: Math.round(peakKmh), toKmh: Math.round(f.speedKmh) });
  }
  return state;
}
