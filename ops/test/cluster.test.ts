import { describe, expect, it } from "vitest";
import { RULES, detectWall, findOverlapping, mergeWall, recentByVehicle, type Observation } from "../src/fogwall/cluster.js";

const T0 = 1_766_100_000_000;
const ob = (vehicleId: string, chainageM: number, secondsAfter = 0, extra: Partial<Observation> = {}): Observation => ({
  vehicleId,
  ts: T0 + secondsAfter * 1000,
  chainageM,
  dir: 1,
  fromKmh: 80,
  toKmh: 35,
  kind: "slowdown",
  ...extra,
});

let n = 0;
const id = () => `fogwall-${++n}`;

describe("detectWall", () => {
  it("needs three different vehicles", () => {
    expect(detectWall(ob("b", 100_200, 10), [ob("a", 100_000)])).toBeNull();
    // Same vehicle slowing twice does not count twice.
    expect(detectWall(ob("a", 100_300, 20), [ob("a", 100_000), ob("b", 100_200, 10)])).toBeNull();
  });

  it("finds a wall when three vehicles slow within 500 m and 2 minutes", () => {
    const w = detectWall(ob("c", 100_450, 60), [ob("a", 100_000), ob("b", 100_200, 30)]);
    expect(w).not.toBeNull();
    expect(w!.chainageStartM).toBe(100_000);
    expect(w!.chainageEndM).toBe(100_450);
    expect(w!.vehicleIds).toEqual(["a", "b", "c"]);
    expect(w!.suggestedKmh).toBe(40);
  });

  it("ignores vehicles more than 500 m apart", () => {
    expect(detectWall(ob("c", 100_900, 60), [ob("a", 100_000), ob("b", 100_200, 30)])).toBeNull();
  });

  it("ignores observations older than 2 minutes", () => {
    const old = ob("a", 100_000, -(RULES.windowMs / 1000) - 1);
    expect(detectWall(ob("c", 100_300, 0), [old, ob("b", 100_200, -10)])).toBeNull();
  });

  it("ignores the other carriageway", () => {
    const other = ob("a", 100_100, 0, { dir: -1 });
    expect(detectWall(ob("c", 100_300, 5), [other, ob("b", 100_200)])).toBeNull();
  });

  it("suggests 30 km/h when a vehicle has stopped", () => {
    const w = detectWall(ob("c", 100_300, 20, { kind: "hardstop", toKmh: 0 }), [ob("a", 100_000), ob("b", 100_100, 10)]);
    expect(w!.suggestedKmh).toBe(30);
    expect(w!.hasHardStop).toBe(true);
  });

  it("suggests 30 km/h when traffic drops to 20 km/h or less", () => {
    const w = detectWall(ob("c", 100_300, 20, { toKmh: 18 }), [ob("a", 100_000), ob("b", 100_100, 10)]);
    expect(w!.suggestedKmh).toBe(30);
  });

  it("picks the densest 500 m stretch that contains the newest vehicle", () => {
    const recent = [ob("a", 99_000), ob("b", 99_400), ob("d", 99_800), ob("e", 99_850)];
    const w = detectWall(ob("c", 99_900, 30), recent);
    expect(w!.vehicleIds).toEqual(["b", "c", "d", "e"]);
    expect(w!.chainageStartM).toBe(99_400);
  });

  it("works in direction -1 too", () => {
    const d = { dir: -1 as const };
    const w = detectWall(ob("c", 50_400, 20, d), [ob("a", 50_000, 0, d), ob("b", 50_250, 10, d)]);
    expect(w!.dir).toBe(-1);
    expect(w!.chainageStartM).toBeLessThan(w!.chainageEndM);
  });
});

describe("recentByVehicle", () => {
  it("keeps only each vehicle's latest observation", () => {
    const r = recentByVehicle([ob("a", 1, 0), ob("a", 2, 10), ob("b", 3, 5)], 1, T0 + 20_000);
    expect(r.find((o) => o.vehicleId === "a")!.chainageM).toBe(2);
    expect(r).toHaveLength(2);
  });
});

describe("mergeWall", () => {
  const detected = detectWall(ob("c", 100_450, 60), [ob("a", 100_000), ob("b", 100_200, 30)])!;

  it("creates a new wall", () => {
    const { wall, changed } = mergeWall(detected, undefined, T0, id);
    expect(changed).toBe(true);
    expect(wall.vehicleIds).toHaveLength(3);
  });

  it("grows an overlapping wall instead of creating a duplicate", () => {
    const { wall: first } = mergeWall(detected, undefined, T0, id);
    const later = detectWall(ob("e", 100_800, 90), [ob("b", 100_400, 70), ob("d", 100_600, 80)])!;
    const existing = findOverlapping(later, [first], T0 + 90_000);
    expect(existing?.wallId).toBe(first.wallId);
    const { wall, changed } = mergeWall(later, existing, T0 + 90_000, id);
    expect(changed).toBe(true);
    expect(wall.wallId).toBe(first.wallId);
    expect(wall.chainageStartM).toBe(100_000);
    expect(wall.chainageEndM).toBe(100_800);
    expect(wall.vehicleIds).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("reports no change when nothing new was learned", () => {
    const { wall: first } = mergeWall(detected, undefined, T0, id);
    const { changed } = mergeWall(detected, first, T0 + 5_000, id);
    expect(changed).toBe(false);
  });

  it("never relaxes the speed advice", () => {
    const { wall: first } = mergeWall({ ...detected, suggestedKmh: 30 }, undefined, T0, id);
    const { wall } = mergeWall({ ...detected, suggestedKmh: 40 }, first, T0 + 5_000, id);
    expect(wall.suggestedKmh).toBe(30);
  });

  it("does not merge with a stale wall or the other direction", () => {
    const { wall: first } = mergeWall(detected, undefined, T0, id);
    expect(findOverlapping(detected, [first], T0 + RULES.activeForMs + 1)).toBeUndefined();
    expect(findOverlapping({ ...detected, dir: -1 }, [first], T0 + 1000)).toBeUndefined();
  });
});
