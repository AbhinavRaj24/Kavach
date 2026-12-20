/**
 * Fog forecast along the corridor: pure functions, so they can be tested without AWS or the network.
 *
 * The corridor is cut into 10 km pieces. Each piece takes the hourly visibility forecast at its
 * midpoint. A demo fog bank (set by hand for a demo) overrides the forecast where it lies.
 * Adjacent pieces with the same risk are merged, and the result is copied to both directions.
 */
import { FOG, riskFor, type Dir, type FogRiskSegment } from "@kohra/shared";
import { corridor, fromChainage } from "@kohra/shared/corridor";

export const HOUR_MS = 3600_000;

export interface SamplePoint {
  fromM: number;
  toM: number;
  lat: number;
  lon: number;
}

/** One sample point per piece of road, at the piece's midpoint. */
export function samplePoints(lengthM = corridor.lengthM, everyM: number = FOG.sampleEveryM): SamplePoint[] {
  const points: SamplePoint[] = [];
  for (let fromM = 0; fromM < lengthM; fromM += everyM) {
    const toM = Math.min(lengthM, fromM + everyM);
    const p = fromChainage((fromM + toM) / 2);
    points.push({ fromM, toM: Math.round(toM), lat: Math.round(p.lat * 1e4) / 1e4, lon: Math.round(p.lon * 1e4) / 1e4 });
  }
  return points;
}

/** A fog bank set by hand for a demo. It wins over the forecast until `until` (epoch ms). */
export interface DemoFog {
  fromKm: number;
  toKm: number;
  visibilityM: number;
  until: number;
}

/** Hourly visibility from the forecast: `vis[point][hour]`, null where the model has no value. */
export interface Visibility {
  /** start of each hour, epoch ms */
  times: number[];
  vis: (number | null)[][];
}

interface Piece {
  fromM: number;
  toM: number;
  visibilityM: number;
}

/** Replace [fromM, toM) in a sorted list of pieces with a new piece. */
function overlay(pieces: Piece[], fog: Piece): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    if (p.toM <= fog.fromM || p.fromM >= fog.toM) {
      out.push(p);
      continue;
    }
    if (p.fromM < fog.fromM) out.push({ ...p, toM: fog.fromM });
    if (p.toM > fog.toM) out.push({ ...p, fromM: fog.toM });
  }
  out.push(fog);
  return out.sort((a, b) => a.fromM - b.fromM);
}

/** Merge touching pieces of the same risk; the merged visibility is the worst of them. */
function merge(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (last && last.toM === p.fromM && riskFor(last.visibilityM) === riskFor(p.visibilityM)) {
      last.toM = p.toM;
      last.visibilityM = Math.min(last.visibilityM, p.visibilityM);
    } else out.push({ ...p });
  }
  return out;
}

/** The segments for one hour, both directions. */
export function segmentsFor(points: SamplePoint[], vis: (number | null)[], demo: DemoFog[]): FogRiskSegment[] {
  let pieces: Piece[] = [];
  points.forEach((p, i) => {
    const v = vis[i];
    if (typeof v === "number" && Number.isFinite(v)) pieces.push({ fromM: p.fromM, toM: p.toM, visibilityM: Math.round(v) });
  });
  for (const d of demo) {
    const fromM = Math.max(0, Math.round(Math.min(d.fromKm, d.toKm) * 1000));
    const toM = Math.min(corridor.lengthM, Math.round(Math.max(d.fromKm, d.toKm) * 1000));
    if (toM > fromM) pieces = overlay(pieces, { fromM, toM, visibilityM: d.visibilityM });
  }
  return ([1, -1] as Dir[]).flatMap((dir) => merge(pieces).map((p) => ({ dir, ...p, risk: riskFor(p.visibilityM) })));
}

/** Every forecast hour as segments. A demo fog bank applies to the hours that start before it ends. */
export function buildHours(points: SamplePoint[], forecast: Visibility, demo: DemoFog[]): { t: number; segments: FogRiskSegment[] }[] {
  return forecast.times.map((t, h) => ({
    t,
    segments: segmentsFor(
      points,
      points.map((_, i) => forecast.vis[i]?.[h] ?? null),
      demo.filter((d) => t < d.until),
    ),
  }));
}

/** The hour that contains `at`, else the first one. */
export function hourAt<T extends { t: number }>(hours: T[], at: number): T | undefined {
  return hours.find((h) => h.t <= at && at < h.t + HOUR_MS) ?? hours[0];
}

/** Open-Meteo hourly visibility for every point in one request (free, no key). */
export function openMeteoUrl(points: SamplePoint[], hours: number): string {
  const q = new URLSearchParams({
    latitude: points.map((p) => p.lat).join(","),
    longitude: points.map((p) => p.lon).join(","),
    hourly: "visibility",
    forecast_hours: String(hours),
    timezone: "GMT",
    timeformat: "unixtime",
  });
  return `https://api.open-meteo.com/v1/forecast?${q}`;
}

/** Parse Open-Meteo's answer (an array, one entry per point, in order). */
export function parseOpenMeteo(body: unknown, pointCount: number): Visibility {
  const list = (Array.isArray(body) ? body : [body]) as { hourly?: { time?: number[]; visibility?: (number | null)[] } }[];
  if (list.length !== pointCount) throw new Error(`Open-Meteo returned ${list.length} locations, expected ${pointCount}`);
  const times = (list[0]?.hourly?.time ?? []).map((s) => s * 1000);
  if (!times.length) throw new Error("Open-Meteo returned no hours");
  return { times, vis: list.map((l) => times.map((_, h) => l.hourly?.visibility?.[h] ?? null)) };
}

/** No forecast at all (Open-Meteo unreachable): hours with no data, so only a demo bank shows. */
export function emptyForecast(points: SamplePoint[], now: number, hours: number): Visibility {
  const start = Math.floor(now / HOUR_MS) * HOUR_MS;
  const times = Array.from({ length: hours }, (_, h) => start + h * HOUR_MS);
  return { times, vis: points.map(() => times.map(() => null)) };
}
