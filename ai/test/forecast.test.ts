import { describe, expect, it } from "vitest";
import { corridor } from "@kohra/shared/corridor";
import { buildHours, emptyForecast, hourAt, HOUR_MS, parseOpenMeteo, samplePoints, segmentsFor } from "../src/lib/forecast";

const points = samplePoints();
const T0 = Date.UTC(2026, 11, 20, 0);

describe("samplePoints", () => {
  it("covers the corridor in 10 km pieces with no gaps", () => {
    expect(points[0]!.fromM).toBe(0);
    expect(points.at(-1)!.toM).toBe(Math.round(corridor.lengthM));
    for (let i = 1; i < points.length; i++) expect(points[i]!.fromM).toBe(points[i - 1]!.toM);
    expect(points.length).toBe(Math.ceil(corridor.lengthM / 10_000));
  });
});

describe("segmentsFor", () => {
  it("merges same-risk neighbours, keeps the worst visibility, and covers both directions", () => {
    const vis = points.map((_, i) => (i === 3 ? 300 : i === 4 ? 150 : i === 5 ? 420 : 6000 - i));
    const segs = segmentsFor(points, vis, []);
    const up = segs.filter((s) => s.dir === 1);
    expect(segs.filter((s) => s.dir === -1)).toHaveLength(up.length);
    expect(up.map((s) => [s.fromM, s.toM, s.risk])).toEqual([
      [0, 30_000, "low"],
      [30_000, 40_000, "dense"],
      [40_000, 50_000, "very_dense"],
      [50_000, 60_000, "dense"],
      [60_000, Math.round(corridor.lengthM), "low"],
    ]);
    expect(up[0]!.visibilityM).toBe(5998);
  });

  it("leaves out pieces with no forecast value", () => {
    const vis = points.map((_, i) => (i === 2 ? null : 5000));
    const up = segmentsFor(points, vis, []).filter((s) => s.dir === 1);
    expect(up.map((s) => [s.fromM, s.toM])).toEqual([
      [0, 20_000],
      [30_000, Math.round(corridor.lengthM)],
    ]);
  });

  it("lays a demo fog bank over the forecast at its exact edges", () => {
    const vis = points.map(() => 8000);
    const up = segmentsFor(points, vis, [{ fromKm: 42.5, toKm: 51, visibilityM: 120, until: Infinity }]).filter((s) => s.dir === 1);
    expect(up.map((s) => [s.fromM, s.toM, s.risk, s.visibilityM])).toEqual([
      [0, 42_500, "low", 8000],
      [42_500, 51_000, "very_dense", 120],
      [51_000, Math.round(corridor.lengthM), "low", 8000],
    ]);
  });
});

describe("buildHours", () => {
  it("applies a demo bank only to hours that start before it ends", () => {
    const forecast = emptyForecast(points, T0 + 10 * 60_000, 3);
    const hours = buildHours(points, forecast, [{ fromKm: 10, toKm: 20, visibilityM: 100, until: T0 + HOUR_MS + 1 }]);
    expect(hours.map((h) => h.segments.length)).toEqual([2, 2, 0]);
    expect(hourAt(hours, T0 + HOUR_MS + 5)!.t).toBe(T0 + HOUR_MS);
  });
});

describe("parseOpenMeteo", () => {
  it("reads one entry per point in order, unix seconds to ms", () => {
    const body = points.map((_, i) => ({ hourly: { time: [T0 / 1000, T0 / 1000 + 3600], visibility: [100 * i, null] } }));
    const f = parseOpenMeteo(body, points.length);
    expect(f.times).toEqual([T0, T0 + HOUR_MS]);
    expect(f.vis[3]).toEqual([300, null]);
  });
  it("rejects a mismatched answer", () => {
    expect(() => parseOpenMeteo([{ hourly: { time: [1], visibility: [1] } }], points.length)).toThrow();
  });
});
