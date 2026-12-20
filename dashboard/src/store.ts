/** Dashboard state: everything the map, the road strip and the side panel draw. */
import { km, towards } from "./corridor";
import type {
  BusEvent, CrashSuspected, Dir, FogRiskUpdated, FogWallDetected, HardBraking, HardStopConfirmed, VehiclePos, WarningsSent,
} from "./types";

export type CrashStatus = "asking" | "driver_ok" | "escalated";

export interface Crash extends CrashSuspected {
  status: CrashStatus;
  notified?: string[];
  updatedAt: number;
}

export interface Stopped extends HardStopConfirmed {
  seenAt: number;
}

/** Stage 1 "braking ahead": short-lived, upgraded to Stopped if the vehicle stops. */
export interface Braking extends HardBraking {
  seenAt: number;
}

export interface Wall extends FogWallDetected {
  seenAt: number;
}

export interface Delivery extends WarningsSent {
  at: number;
}

export type Severity = "info" | "warn" | "alert" | "ok";

export interface FeedItem {
  id: string;
  at: number;
  severity: Severity;
  text: string;
  /** Where to fly when the item is clicked. */
  focus?: { lon: number; lat: number } | { chainageM: number };
}

export interface State {
  vehicles: VehiclePos[];
  /** When each vehicle last reported (browser clock). */
  seenAt: Record<string, number>;
  positionsAt: number;
  stopped: Record<string, Stopped>;
  braking: Record<string, Braking>;
  crashes: Record<string, Crash>;
  walls: Record<string, Wall>;
  fogRisk: FogRiskUpdated | null;
  deliveries: Delivery[];
  feed: FeedItem[];
}

export const initialState: State = {
  vehicles: [],
  seenAt: {},
  positionsAt: 0,
  stopped: {},
  braking: {},
  crashes: {},
  walls: {},
  fogRisk: null,
  deliveries: [],
  feed: [],
};

export type Action =
  | { type: "positions"; ts: number; vehicles: VehiclePos[] }
  | { type: "event"; event: BusEvent; at: number }
  | { type: "expire"; now: number }
  | { type: "reset" };

const WALL_ACTIVE_MS = 15 * 60 * 1000;
const STOPPED_MAX_MS = 15 * 60 * 1000;
const CRASH_OK_SHOW_MS = 2 * 60 * 1000;
const FEED_MAX = 80;
const MOVING_AGAIN_KMH = 10;
/** Matches HAZARD_TTL_S.hard_braking in @kohra/shared. */
const BRAKING_SHOW_MS = 45 * 1000;
/** Vehicles that haven't reported for this long leave the map (core's own cut-off is 60 s). */
const VEHICLE_STALE_MS = 60 * 1000;

let feedSeq = 0;
function addFeed(s: State, item: Omit<FeedItem, "id">): FeedItem[] {
  return [{ ...item, id: `f${++feedSeq}` }, ...s.feed].slice(0, FEED_MAX);
}

const pct = (n: number) => `${Math.round(n)} ms`;

function onEvent(s: State, e: BusEvent, at: number): State {
  switch (e.type) {
    case "HardStopConfirmed": {
      const d = e.detail;
      // The vehicle stopped: its "braking ahead" hazard is now a stopped-vehicle hazard.
      const braking = Object.fromEntries(Object.entries(s.braking).filter(([, b]) => b.vehicleId !== d.vehicleId));
      return {
        ...s,
        braking,
        stopped: { ...s.stopped, [d.hazardId]: { ...d, seenAt: at } },
        feed: addFeed(s, {
          at, severity: "alert", focus: { lon: d.lon, lat: d.lat },
          text: `Vehicle stopped at ${km(d.chainageM)} ${towards(d.dir)}. Traffic behind it is being warned.`,
        }),
      };
    }
    case "HardBraking": {
      const d = e.detail;
      const known = Boolean(s.braking[d.hazardId]);
      return {
        ...s,
        braking: { ...s.braking, [d.hazardId]: { ...d, seenAt: at } },
        feed: addFeed(s, {
          at, severity: "warn", focus: { lon: d.lon, lat: d.lat },
          text: known
            ? `Braking at ${km(d.chainageM)} confirmed by another vehicle. Warning upgraded.`
            : `Hard braking at ${km(d.chainageM)} ${towards(d.dir)} (${d.decelMs2.toFixed(1)} m/s²). Vehicles up to 300 m behind warned.`,
        }),
      };
    }
    case "SharpSlowdown": {
      const d = e.detail;
      return {
        ...s,
        feed: addFeed(s, {
          at, severity: "info", focus: { chainageM: d.chainageM },
          text: `Sharp slowdown at ${km(d.chainageM)} ${towards(d.dir)}, ${Math.round(d.fromKmh)} to ${Math.round(d.toKmh)} km/h.`,
        }),
      };
    }
    case "WarningsSent": {
      const d = e.detail;
      return {
        ...s,
        deliveries: [{ ...d, at }, ...s.deliveries].slice(0, 12),
        feed: addFeed(s, {
          at, severity: "info",
          text: `${d.recipients} ${d.recipients === 1 ? "vehicle" : "vehicles"} warned. Typical delivery ${pct(d.p50LatencyMs)}, slowest ${pct(d.maxLatencyMs)}.`,
        }),
      };
    }
    case "FogWallDetected": {
      const d = e.detail;
      const known = Boolean(s.walls[d.wallId]);
      return {
        ...s,
        walls: { ...s.walls, [d.wallId]: { ...d, seenAt: at } },
        feed: addFeed(s, {
          at, severity: "warn", focus: { chainageM: (d.chainageStartM + d.chainageEndM) / 2 },
          text: known
            ? `Fog wall ${km(d.chainageStartM)} to ${km(d.chainageEndM)} now covers ${d.vehicleCount} slowed vehicles. Advice: ${d.suggestedKmh} km/h.`
            : `Fog wall ${km(d.chainageStartM)} to ${km(d.chainageEndM)} ${towards(d.dir)}. ${d.vehicleCount} vehicles slowed sharply. Advice: ${d.suggestedKmh} km/h.`,
        }),
      };
    }
    case "FogRiskUpdated": {
      const dense = e.detail.segments.filter((x) => x.risk !== "low").length;
      return {
        ...s,
        fogRisk: e.detail,
        feed: addFeed(s, {
          at, severity: "info",
          text: dense
            ? `Fog forecast updated: ${dense} ${dense === 1 ? "stretch" : "stretches"} with dense fog.`
            : "Fog forecast updated: no dense fog expected.",
        }),
      };
    }
    case "CrashSuspected": {
      const d = e.detail;
      return {
        ...s,
        crashes: { ...s.crashes, [d.crashId]: { ...d, status: "asking", updatedAt: at } },
        feed: addFeed(s, {
          at, severity: "alert", focus: { lon: d.lon, lat: d.lat },
          text: `Possible crash at ${km(d.chainageM)} ${towards(d.dir)} (${d.peakG.toFixed(1)} g). Asking the driver if they're OK.`,
        }),
      };
    }
    case "CrashDriverResponded": {
      const c = s.crashes[e.detail.crashId];
      if (!c) return s;
      return {
        ...s,
        crashes: { ...s.crashes, [c.crashId]: { ...c, status: "driver_ok", updatedAt: at } },
        feed: addFeed(s, {
          at, severity: "ok", focus: { lon: c.lon, lat: c.lat },
          text: `Driver at ${km(c.chainageM)} says they're OK.`,
        }),
      };
    }
    case "CrashEscalated": {
      const d = e.detail;
      const c = s.crashes[d.crashId];
      const base: Crash = c ?? {
        crashId: d.crashId, vehicleId: d.vehicleId, ts: at, lat: d.lat, lon: d.lon,
        chainageM: NaN, dir: 1 as Dir, peakG: NaN, status: "escalated", updatedAt: at,
      };
      return {
        ...s,
        crashes: { ...s.crashes, [d.crashId]: { ...base, status: "escalated", notified: d.notified, updatedAt: at } },
        feed: addFeed(s, {
          at, severity: "alert", focus: { lon: d.lon ?? base.lon, lat: d.lat ?? base.lat },
          text: `No answer from the driver. Help notified: ${d.notified.join(", ")}.`,
        }),
      };
    }
  }
}

export function reducer(s: State, a: Action): State {
  switch (a.type) {
    case "reset":
      return initialState;
    case "positions": {
      // Core sends only the vehicles that changed: merge by vehicleId.
      const byId = new Map(s.vehicles.map((v) => [v.vehicleId, v]));
      const seenAt = { ...s.seenAt };
      for (const v of a.vehicles) {
        byId.set(v.vehicleId, v);
        seenAt[v.vehicleId] = a.ts;
      }
      // A stopped vehicle that is moving again is no longer a hazard.
      // Only fixes taken after the stop count: the last fix before it can arrive just after the event.
      const movingSince = new Map(a.vehicles.filter((v) => v.speedKmh > MOVING_AGAIN_KMH).map((v) => [v.vehicleId, v.ts]));
      const movedOff = (h: Stopped) => (movingSince.get(h.vehicleId) ?? -Infinity) > h.ts;
      const stopped = Object.fromEntries(Object.entries(s.stopped).filter(([, h]) => !movedOff(h)));
      const cleared = Object.values(s.stopped).filter(movedOff);
      let feed = s.feed;
      for (const h of cleared) {
        feed = addFeed({ ...s, feed }, {
          at: a.ts, severity: "ok", focus: { lon: h.lon, lat: h.lat },
          text: `Stopped vehicle at ${km(h.chainageM)} is moving again.`,
        });
      }
      return { ...s, vehicles: [...byId.values()], seenAt, positionsAt: a.ts, stopped, feed };
    }
    case "event":
      return onEvent(s, a.event, a.at);
    case "expire": {
      const walls = Object.fromEntries(Object.entries(s.walls).filter(([, w]) => a.now - w.seenAt < WALL_ACTIVE_MS));
      const stopped = Object.fromEntries(Object.entries(s.stopped).filter(([, h]) => a.now - h.seenAt < STOPPED_MAX_MS));
      const braking = Object.fromEntries(Object.entries(s.braking).filter(([, b]) => a.now - b.seenAt < BRAKING_SHOW_MS));
      const vehicles = s.vehicles.filter((v) => a.now - (s.seenAt[v.vehicleId] ?? 0) < VEHICLE_STALE_MS);
      const crashes = Object.fromEntries(
        Object.entries(s.crashes).filter(([, c]) => !(c.status === "driver_ok" && a.now - c.updatedAt > CRASH_OK_SHOW_MS)),
      );
      if (
        Object.keys(walls).length === Object.keys(s.walls).length &&
        Object.keys(stopped).length === Object.keys(s.stopped).length &&
        Object.keys(braking).length === Object.keys(s.braking).length &&
        vehicles.length === s.vehicles.length &&
        Object.keys(crashes).length === Object.keys(s.crashes).length
      ) return s;
      const seenAt = vehicles.length === s.vehicles.length
        ? s.seenAt
        : Object.fromEntries(vehicles.map((v) => [v.vehicleId, s.seenAt[v.vehicleId] ?? a.now]));
      return { ...s, walls, stopped, braking, crashes, vehicles, seenAt };
    }
  }
}
