import { describe, expect, it } from "vitest";
import { fromChainage, makeCorridor, sliceCorridor } from "./corridor";
import { initialState, reducer } from "./store";
import { parseBusEvent } from "./types";

const line = makeCorridor([[77.5, 28.4], [77.6, 28.2], [77.8, 27.9]]);

describe("corridor", () => {
  it("measures and interpolates along the line", () => {
    expect(line.lengthM).toBeGreaterThan(50_000);
    expect(fromChainage(line, 0)).toEqual([77.5, 28.4]);
    expect(fromChainage(line, line.lengthM)).toEqual([77.8, 27.9]);
    const mid = fromChainage(line, line.cum[1]);
    expect(mid[0]).toBeCloseTo(77.6, 6);
  });
  it("slices a stretch in either order", () => {
    const a = sliceCorridor(line, 10_000, 40_000);
    const b = sliceCorridor(line, 40_000, 10_000);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(2);
  });
});

describe("parseBusEvent", () => {
  it("accepts the raw EventBridge shape and camelCase variants", () => {
    const detail = { crashId: "c", vehicleId: "v", ok: true };
    expect(parseBusEvent({ "detail-type": "CrashDriverResponded", detail })?.type).toBe("CrashDriverResponded");
    expect(parseBusEvent({ detailType: "CrashDriverResponded", detail })?.type).toBe("CrashDriverResponded");
    expect(parseBusEvent({ "detail-type": "Unknown", detail })).toBeNull();
    expect(parseBusEvent(null)).toBeNull();
  });
});

describe("store", () => {
  it("tracks a crash from suspected to escalated", () => {
    let s = reducer(initialState, {
      type: "event", at: 1,
      event: { type: "CrashSuspected", detail: { crashId: "c1", vehicleId: "v1", ts: 1, lat: 27.4, lon: 77.8, chainageM: 127_000, dir: 1, peakG: 6 } },
    });
    expect(s.crashes.c1.status).toBe("asking");
    s = reducer(s, { type: "event", at: 2, event: { type: "CrashEscalated", detail: { crashId: "c1", vehicleId: "v1", lat: 27.4, lon: 77.8, notified: ["patrol"] } } });
    expect(s.crashes.c1.status).toBe("escalated");
    expect(s.feed[0].text).toMatch(/Help notified: patrol/);
  });

  it("clears a stopped vehicle once it moves again", () => {
    let s = reducer(initialState, {
      type: "event", at: 1,
      event: { type: "HardStopConfirmed", detail: { hazardId: "h1", vehicleId: "v1", ts: 1, lat: 27.4, lon: 77.8, chainageM: 1000, dir: 1, speedBeforeKmh: 60 } },
    });
    expect(Object.keys(s.stopped)).toEqual(["h1"]);
    s = reducer(s, { type: "positions", ts: 2, vehicles: [{ vehicleId: "v1", kind: "car", sim: true, lat: 0, lon: 0, chainageM: 1010, dir: 1, speedKmh: 30, ts: 2 }] });
    expect(Object.keys(s.stopped)).toEqual([]);
  });

  it("keeps a stopped vehicle when a fix from before the stop arrives late", () => {
    let s = reducer(initialState, {
      type: "event", at: 1,
      event: { type: "HardStopConfirmed", detail: { hazardId: "h1", vehicleId: "v1", ts: 5000, lat: 27.4, lon: 77.8, chainageM: 1000, dir: 1, speedBeforeKmh: 60 } },
    });
    s = reducer(s, { type: "positions", ts: 2, vehicles: [{ vehicleId: "v1", kind: "car", sim: false, lat: 0, lon: 0, chainageM: 995, dir: 1, speedKmh: 25, ts: 4200 }] });
    expect(Object.keys(s.stopped)).toEqual(["h1"]);
    expect(s.feed.some((f) => /moving again/.test(f.text))).toBe(false);
  });

  it("expires fog walls after 15 minutes", () => {
    let s = reducer(initialState, {
      type: "event", at: 0,
      event: { type: "FogWallDetected", detail: { wallId: "w1", dir: 1, chainageStartM: 1, chainageEndM: 2, suggestedKmh: 40, vehicleCount: 3, ts: 0 } },
    });
    s = reducer(s, { type: "expire", now: 14 * 60_000 });
    expect(Object.keys(s.walls)).toHaveLength(1);
    s = reducer(s, { type: "expire", now: 16 * 60_000 });
    expect(Object.keys(s.walls)).toHaveLength(0);
  });

  it("merges position deltas and drops vehicles that stop reporting", () => {
    const v = (id: string, m: number) => ({ vehicleId: id, kind: "car" as const, sim: true, lat: 0, lon: 0, chainageM: m, dir: 1 as const, speedKmh: 80, ts: 0 });
    let s = reducer(initialState, { type: "positions", ts: 0, vehicles: [v("a", 100), v("b", 200)] });
    s = reducer(s, { type: "positions", ts: 50_000, vehicles: [v("a", 150)] });
    expect(s.vehicles.map((x) => [x.vehicleId, x.chainageM])).toEqual([["a", 150], ["b", 200]]);
    s = reducer(s, { type: "expire", now: 70_000 });
    expect(s.vehicles.map((x) => x.vehicleId)).toEqual(["a"]);
  });

  it("shows hard braking until the vehicle stops or 45 s pass", () => {
    const braking = { hazardId: "b1", vehicleId: "v1", ts: 0, lat: 27.4, lon: 77.8, chainageM: 1000, dir: 1 as const, decelMs2: 5.2, level: "soft" as const };
    let s = reducer(initialState, { type: "event", at: 0, event: { type: "HardBraking", detail: braking } });
    expect(Object.keys(s.braking)).toEqual(["b1"]);
    expect(reducer(s, { type: "expire", now: 46_000 }).braking).toEqual({});
    s = reducer(s, {
      type: "event", at: 5_000,
      event: { type: "HardStopConfirmed", detail: { hazardId: "h1", vehicleId: "v1", ts: 5_000, lat: 27.4, lon: 77.8, chainageM: 1010, dir: 1, speedBeforeKmh: 60 } },
    });
    expect(s.braking).toEqual({});
    expect(Object.keys(s.stopped)).toEqual(["h1"]);
  });
});
