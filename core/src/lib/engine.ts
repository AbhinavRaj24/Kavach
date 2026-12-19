/**
 * The warning engine.
 *
 * A hazard (stopped vehicle, crash, fog wall) sits at a chainage, for traffic in one direction.
 * - When it is created, every vehicle up to its warn range behind it gets a warning at once.
 * - As each vehicle closes in, it is warned again each time it crosses a distance step
 *   (1500, 1000, 700, 500, 300, 200, 100 m for a stopped vehicle).
 * - A conditional write per (hazard, vehicle, step) makes sure no step is announced twice,
 *   however many Lambda instances run at once.
 *
 * Delivery time is measured on the server only (no phone clocks involved): from the moment
 * the server receives the stop to the moment it receives the recipient's ack. That is a
 * round trip, so it is an upper bound on one-way delivery.
 */
import { DeleteCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { HAZARD_TTL_S, RULES, TABLES, voiceKeyFor, warnStepFor, type Dir, type HazardKind, type VehicleState, type WarningMsg, type WarnLevel } from "@kohra/shared";
import { distanceAhead, upstreamRange } from "@kohra/shared/corridor";
import { ddb, emit, ttlIn } from "./aws";
import { sendTo } from "./clients";

export interface Hazard {
  hazardId: string;
  hazard: HazardKind;
  dir: Dir;
  /** the edge approaching traffic meets first */
  chainageM: number;
  lat: number;
  lon: number;
  /** vehicle that caused it (stopped / crashed); absent for fog walls */
  vehicleId?: string;
  suggestedKmh?: number;
  /** hard_braking only */
  level?: WarnLevel;
  /** when the source phone detected it (its own clock; shown, never used for latency) */
  sourceTs: number;
  /** when the server learned of it */
  receivedAt: number;
  /** vehicleId -> last step announced (m) */
  warned: Record<string, number>;
  initialRecipients?: number;
  /** server times at which first-warning acks arrived */
  ackTimes?: number[];
  ttl: number;
}

const RANGE_M: Record<HazardKind, number> = {
  stopped_vehicle: RULES.warnRangeM,
  crash: RULES.warnRangeM,
  fog_wall: RULES.fogWallWarnRangeM,
  hard_braking: RULES.brakingWarnRangeM,
};

const SUGGESTED_KMH: Record<HazardKind, number> = { stopped_vehicle: 30, crash: 30, fog_wall: 40, hard_braking: 40 };

/* ---------------- active hazards, cached briefly per Lambda instance ---------------- */

let cache: { at: number; hazards: Hazard[] } | undefined;
const CACHE_MS = 1000;

export async function activeHazards(): Promise<Hazard[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.hazards;
  const nowS = Date.now() / 1000;
  const items: Hazard[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await ddb.send(new ScanCommand({ TableName: TABLES.hazards, ExclusiveStartKey: start }));
    items.push(...((res.Items ?? []) as Hazard[]));
    start = res.LastEvaluatedKey;
  } while (start);
  cache = { at: Date.now(), hazards: items.filter((h) => h.ttl > nowS) };
  return cache.hazards;
}

/* ---------------- creating a hazard and the first fan-out ---------------- */

export interface NewHazard {
  hazardId: string;
  hazard: HazardKind;
  dir: Dir;
  chainageM: number;
  lat: number;
  lon: number;
  vehicleId?: string;
  suggestedKmh?: number;
  /** hard_braking only: measured deceleration, m/s² */
  decelMs2?: number;
  sourceTs: number;
  receivedAt: number;
}

/**
 * Stage 1 braking is "strong" when it was very hard on its own, or when another vehicle
 * braked hard close by and recently (corroboration: Nexar-style, but it never blocks a warning).
 */
async function brakingLevel(n: NewHazard): Promise<WarnLevel> {
  if ((n.decelMs2 ?? 0) >= RULES.brakingStrongDecelMs2) return "strong";
  const others = (await activeHazards()).filter(
    (h) =>
      h.hazard === "hard_braking" &&
      h.vehicleId !== n.vehicleId &&
      h.dir === n.dir &&
      Math.abs(h.chainageM - n.chainageM) <= RULES.brakingCorroborateM &&
      n.receivedAt - h.receivedAt <= RULES.brakingCorroborateMs,
  );
  return others.length ? "strong" : "soft";
}

/** Store a hazard and warn everyone behind it. Returns how many vehicles were warned, and the level. */
export async function createHazard(n: NewHazard): Promise<{ delivered: number; level?: WarnLevel }> {
  const { decelMs2: _, ...rest } = n;
  const h: Hazard = {
    ...rest,
    suggestedKmh: n.suggestedKmh ?? SUGGESTED_KMH[n.hazard],
    level: n.hazard === "hard_braking" ? await brakingLevel(n) : undefined,
    warned: {},
    ttl: ttlIn(HAZARD_TTL_S[n.hazard]),
  };

  const targets = (await vehiclesBehind(h)).filter((v) => v.vehicleId !== h.vehicleId);
  h.initialRecipients = targets.length;
  h.warned = Object.fromEntries(targets.map((v) => [v.vehicleId, warnStepFor(h.hazard, v.distanceM)]));
  await ddb.send(new PutCommand({ TableName: TABLES.hazards, Item: h }));
  cache = undefined;

  const results = await Promise.allSettled(targets.map((v) => sendTo(v.connectionId, warning(h, v.vehicleId, v.distanceM, true))));
  const delivered = results.filter((r) => r.status === "fulfilled" && r.value).length;
  if (delivered !== targets.length) {
    await ddb.send(new UpdateCommand({ TableName: TABLES.hazards, Key: { hazardId: h.hazardId }, UpdateExpression: "SET initialRecipients = :n", ExpressionAttributeValues: { ":n": delivered } }));
  }
  if (delivered === 0) await emit("WarningsSent", { hazardId: h.hazardId, recipients: 0, p50LatencyMs: 0, maxLatencyMs: 0 });
  console.log(JSON.stringify({ msg: "hazard created", hazardId: h.hazardId, hazard: h.hazard, level: h.level, chainageM: h.chainageM, dir: h.dir, warned: delivered, fanOutMs: Date.now() - h.receivedAt }));
  return { delivered, level: h.level };
}

interface Behind {
  vehicleId: string;
  connectionId: string;
  distanceM: number;
}

async function vehiclesBehind(h: Hazard): Promise<Behind[]> {
  const [lo, hi] = upstreamRange(h.chainageM, h.dir, RANGE_M[h.hazard]);
  const res = await ddb.send(
    new QueryCommand({
      TableName: TABLES.vehicles,
      IndexName: "byDir",
      KeyConditionExpression: "#d = :d AND chainageM BETWEEN :lo AND :hi",
      ExpressionAttributeNames: { "#d": "dir" },
      ExpressionAttributeValues: { ":d": h.dir, ":lo": lo, ":hi": hi },
    }),
  );
  const fresh = Date.now() - 60_000;
  return (res.Items ?? [])
    .filter((v) => v.connectionId && ((v.seenAt as number | undefined) ?? 0) > fresh)
    .map((v) => ({ vehicleId: v.vehicleId as string, connectionId: v.connectionId as string, distanceM: distanceAhead(v.chainageM as number, h.chainageM, h.dir) }))
    .filter((v) => v.distanceM > 0);
}

function warning(h: Hazard, vehicleId: string, distanceM: number, initial: boolean): WarningMsg {
  const step = warnStepFor(h.hazard, distanceM);
  return {
    type: "warning",
    vehicleId,
    // hazardId~vehicleId~step~initial: lets the ack be matched without another lookup.
    // initial = 1 only for the fan-out when the hazard is created: delivery time counts those alone.
    warningId: [h.hazardId, vehicleId, step, initial ? 1 : 0].join("~"),
    hazardId: h.hazardId,
    hazard: h.hazard,
    distanceM: Math.round(distanceM / 10) * 10,
    suggestedKmh: h.suggestedKmh,
    level: h.level,
    voiceKey: voiceKeyFor(h.hazard, distanceM, h.level),
    sourceTs: h.sourceTs,
    sentTs: Date.now(),
  };
}

/* ---------------- re-warning as vehicles close in ---------------- */

/**
 * Call with every fresh position. Sends a warning to each vehicle that has just crossed
 * a new distance step towards an active hazard, and clears stopped-vehicle hazards
 * whose vehicle has driven off.
 */
export async function onPositions(states: VehicleState[], connectionId: string): Promise<void> {
  const hazards = await activeHazards();
  if (!hazards.length) return;
  const work: Promise<unknown>[] = [];

  for (const v of states) {
    for (const h of hazards) {
      if (h.vehicleId === v.vehicleId) {
        if (sourceHasMovedOn(h, v)) work.push(clearHazard(h.hazardId));
        continue;
      }
      if (h.dir !== v.dir) continue;
      const d = distanceAhead(v.chainageM, h.chainageM, h.dir);
      if (d <= 0 || d > RANGE_M[h.hazard]) continue;
      const step = warnStepFor(h.hazard, d);
      const last = h.warned?.[v.vehicleId];
      if (last !== undefined && last <= step) continue;
      work.push(warnIfNewStep(h, v.vehicleId, d, step, connectionId));
    }
  }
  await Promise.allSettled(work);
}

async function warnIfNewStep(h: Hazard, vehicleId: string, distanceM: number, step: number, connectionId: string) {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLES.hazards,
        Key: { hazardId: h.hazardId },
        UpdateExpression: "SET warned.#v = :s",
        ConditionExpression: "attribute_exists(hazardId) AND (attribute_not_exists(warned.#v) OR warned.#v > :s)",
        ExpressionAttributeNames: { "#v": vehicleId },
        ExpressionAttributeValues: { ":s": step },
      }),
    );
  } catch (e) {
    if ((e as { name?: string }).name === "ConditionalCheckFailedException") return;
    throw e;
  }
  (h.warned ??= {})[vehicleId] = step;
  // Re-warnings and vehicles that drive into range later: not part of the delivery-time measurement.
  await sendTo(connectionId, warning(h, vehicleId, distanceM, false));
}

/** A stopped vehicle that drives off, or a braking vehicle that speeds up again or moves well past the spot. */
function sourceHasMovedOn(h: Hazard, v: VehicleState): boolean {
  const moved = Math.abs(v.chainageM - h.chainageM);
  if (h.hazard === "stopped_vehicle") return v.speedKmh > 15 && moved > 100;
  if (h.hazard === "hard_braking") return (v.speedKmh >= RULES.brakingMinSpeedKmh && Date.now() - h.receivedAt > 8000) || moved > RULES.brakingWarnRangeM;
  return false;
}

/** Clear a vehicle's own hazards of one kind, e.g. its "braking" once it is confirmed "stopped". */
export async function clearVehicleHazards(vehicleId: string, kind: HazardKind): Promise<void> {
  const mine = (await activeHazards()).filter((h) => h.vehicleId === vehicleId && h.hazard === kind);
  await Promise.all(mine.map((h) => clearHazard(h.hazardId)));
}

export async function clearHazard(hazardId: string): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: TABLES.hazards, Key: { hazardId } }));
  cache = undefined;
  console.log(JSON.stringify({ msg: "hazard cleared", hazardId }));
}

/* ---------------- acks and delivery time ---------------- */

export async function onAck(warningId: string, serverNow: number): Promise<void> {
  const [hazardId, , , first] = warningId.split("~");
  if (!hazardId || first !== "1") return;
  let item: Hazard;
  try {
    // Store the ack time, not a latency: no need to read the hazard first.
    const res = await ddb.send(
      new UpdateCommand({
        TableName: TABLES.hazards,
        Key: { hazardId },
        UpdateExpression: "SET ackTimes = list_append(if_not_exists(ackTimes, :e), :t)",
        ConditionExpression: "attribute_exists(hazardId)",
        ExpressionAttributeValues: { ":e": [], ":t": [serverNow] },
        ReturnValues: "ALL_NEW",
      }),
    );
    item = res.Attributes as Hazard;
  } catch (e) {
    if ((e as { name?: string }).name === "ConditionalCheckFailedException") return;
    throw e;
  }
  const ackTimes = item.ackTimes ?? [];
  const lat = ackTimes.map((t) => t - item.receivedAt).sort((a, b) => a - b);
  if (lat.length === item.initialRecipients) {
    await emit("WarningsSent", {
      hazardId,
      recipients: lat.length,
      p50LatencyMs: lat[Math.floor((lat.length - 1) / 2)]!,
      maxLatencyMs: lat[lat.length - 1]!,
    });
  }
}

/** Is there already an active hazard of this kind from this vehicle near here? */
export async function duplicateNear(vehicleId: string, kind: HazardKind, chainageM: number): Promise<boolean> {
  const within = kind === "hard_braking" ? RULES.brakingWarnRangeM : 150;
  return (await activeHazards()).some((h) => h.vehicleId === vehicleId && h.hazard === kind && Math.abs(h.chainageM - chainageM) < within);
}
