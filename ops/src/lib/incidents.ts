/**
 * The kohra-incidents table (owned by Part B).
 *
 * Keys: PK `incidentId`. GSI `byType`: PK `gsiPk`, SK `ts` (epoch ms).
 *
 * | type       | incidentId                  | gsiPk         | kept           |
 * |------------|-----------------------------|---------------|----------------|
 * | fog_wall   | wallId ("fogwall-...")      | "fog_wall"    | history        |
 * | crash      | crashId (from Part A)       | "crash"       | history        |
 * | obs        | "obs#<vehicleId>#<ts>"      | "obs#<dir>"   | 10 min (TTL)   |
 *
 * Part C: to read recent incidents for the briefing, query the `byType` index
 * with gsiPk = "fog_wall" or "crash" and ts >= now - 24h.
 * `obs` rows are the detector's short-term memory and expire on their own.
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, env } from "./aws.js";
import type { Dir } from "../contracts.js";
import type { Observation, WallRecord } from "../fogwall/cluster.js";

const table = () => env("INCIDENTS_TABLE");
const OBS_TTL_S = 10 * 60;

export function obsGsiPk(dir: Dir): string {
  return `obs#${dir}`;
}

export async function putObservation(o: Observation): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: table(),
      Item: {
        incidentId: `obs#${o.vehicleId}#${o.ts}`,
        type: "obs",
        gsiPk: obsGsiPk(o.dir),
        ts: o.ts,
        ttl: Math.floor(o.ts / 1000) + OBS_TTL_S,
        vehicleId: o.vehicleId,
        chainageM: o.chainageM,
        dir: o.dir,
        fromKmh: o.fromKmh,
        toKmh: o.toKmh,
        kind: o.kind,
      },
    }),
  );
}

export async function recentObservations(dir: Dir, sinceTs: number): Promise<Observation[]> {
  const out = await ddb.send(
    new QueryCommand({
      TableName: table(),
      IndexName: "byType",
      KeyConditionExpression: "gsiPk = :pk AND ts >= :since",
      ExpressionAttributeValues: { ":pk": obsGsiPk(dir), ":since": sinceTs },
    }),
  );
  return (out.Items ?? []).map((i) => ({
    vehicleId: i.vehicleId,
    ts: i.ts,
    chainageM: i.chainageM,
    dir: i.dir,
    fromKmh: i.fromKmh,
    toKmh: i.toKmh,
    kind: i.kind,
  }));
}

export async function activeWalls(sinceTs: number): Promise<WallRecord[]> {
  const out = await ddb.send(
    new QueryCommand({
      TableName: table(),
      IndexName: "byType",
      KeyConditionExpression: "gsiPk = :pk AND ts >= :since",
      ExpressionAttributeValues: { ":pk": "fog_wall", ":since": sinceTs },
    }),
  );
  return (out.Items ?? []).map((i) => ({
    wallId: i.incidentId,
    dir: i.dir,
    chainageStartM: i.chainageStartM,
    chainageEndM: i.chainageEndM,
    vehicleIds: i.vehicleIds ?? [],
    suggestedKmh: i.suggestedKmh,
    firstTs: i.firstTs,
    lastTs: i.ts,
  }));
}

export async function putWall(w: WallRecord): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: table(),
      Item: {
        incidentId: w.wallId,
        type: "fog_wall",
        gsiPk: "fog_wall",
        ts: w.lastTs,
        firstTs: w.firstTs,
        dir: w.dir,
        chainageStartM: w.chainageStartM,
        chainageEndM: w.chainageEndM,
        vehicleIds: w.vehicleIds,
        vehicleCount: w.vehicleIds.length,
        suggestedKmh: w.suggestedKmh,
      },
    }),
  );
}

/* ---------- Crash incidents ---------- */

export interface CrashStep {
  step: string;
  at: string; // ISO time
  note?: string;
}

export function step(stepName: string, note?: string): CrashStep {
  return { step: stepName, at: new Date().toISOString(), ...(note ? { note } : {}) };
}

export async function getIncident(incidentId: string): Promise<Record<string, any> | undefined> {
  const out = await ddb.send(new GetCommand({ TableName: table(), Key: { incidentId } }));
  return out.Item;
}

export async function putCrash(item: Record<string, unknown>): Promise<void> {
  await ddb.send(new PutCommand({ TableName: table(), Item: { type: "crash", gsiPk: "crash", ...item } }));
}

/** Append a step to a crash record and set its status (and any extra fields). */
export async function addCrashStep(
  crashId: string,
  s: CrashStep,
  status: string,
  extra: Record<string, unknown> = {},
  removeTaskToken = false,
): Promise<void> {
  const names: Record<string, string> = { "#steps": "steps", "#status": "status" };
  const values: Record<string, unknown> = { ":s": [s], ":empty": [], ":status": status };
  const sets = ["#steps = list_append(if_not_exists(#steps, :empty), :s)", "#status = :status"];
  Object.entries(extra).forEach(([k, v], idx) => {
    names[`#x${idx}`] = k;
    values[`:x${idx}`] = v;
    sets.push(`#x${idx} = :x${idx}`);
  });
  await ddb.send(
    new UpdateCommand({
      TableName: table(),
      Key: { incidentId: crashId },
      UpdateExpression: `SET ${sets.join(", ")}${removeTaskToken ? " REMOVE taskToken" : ""}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }),
  );
}
