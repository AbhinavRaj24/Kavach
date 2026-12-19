/** Chainage helpers for drawing fog walls and fog-risk stretches on the map. */
import { corridor as shared } from "@kohra/shared/corridor";

export type LonLat = [number, number];

export interface Corridor {
  coords: LonLat[];
  /** Cumulative distance in metres at each vertex. */
  cum: number[];
  lengthM: number;
}

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineM(a: LonLat, b: LonLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function makeCorridor(coords: LonLat[]): Corridor {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineM(coords[i - 1], coords[i]));
  return { coords, cum, lengthM: cum[cum.length - 1] ?? 0 };
}

/** Accepts a FeatureCollection, Feature, LineString or MultiLineString. Uses the longest line. */
export function corridorFromGeoJSON(gj: any): Corridor {
  const lines: LonLat[][] = [];
  const visit = (g: any) => {
    if (!g) return;
    if (g.type === "FeatureCollection") g.features.forEach((f: any) => visit(f));
    else if (g.type === "Feature") visit(g.geometry);
    else if (g.type === "LineString") lines.push(g.coordinates);
    else if (g.type === "MultiLineString") lines.push(...g.coordinates);
  };
  visit(gj);
  if (!lines.length) throw new Error("The corridor file has no LineString");
  const longest = lines.map(makeCorridor).sort((a, b) => b.lengthM - a.lengthM)[0];
  return longest;
}

/** The Yamuna Expressway line from @kohra/shared: the same chainage the warning network uses. */
export function sharedCorridor(): Corridor {
  return makeCorridor(shared.points as LonLat[]);
}

/** Main-carriageway toll plazas, in km from Greater Noida. */
export const TOLL_PLAZAS_KM = shared.tollPlazas.map((t) => t.chainageM / 1000);

export async function loadCorridor(url: string): Promise<Corridor> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't load the corridor (${res.status})`);
  return corridorFromGeoJSON(await res.json());
}

function segmentIndex(c: Corridor, m: number): number {
  let lo = 0, hi = c.cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c.cum[mid] <= m) lo = mid; else hi = mid;
  }
  return lo;
}

export function fromChainage(c: Corridor, m: number): LonLat {
  const x = Math.max(0, Math.min(c.lengthM, m));
  const i = segmentIndex(c, x);
  const a = c.coords[i], b = c.coords[Math.min(i + 1, c.coords.length - 1)];
  const segLen = c.cum[i + 1] - c.cum[i] || 1;
  const t = (x - c.cum[i]) / segLen;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** The stretch of road between two chainages, in either order. */
export function sliceCorridor(c: Corridor, fromM: number, toM: number): LonLat[] {
  const lo = Math.max(0, Math.min(fromM, toM));
  const hi = Math.min(c.lengthM, Math.max(fromM, toM));
  const out: LonLat[] = [fromChainage(c, lo)];
  for (let i = 0; i < c.coords.length; i++) if (c.cum[i] > lo && c.cum[i] < hi) out.push(c.coords[i]);
  out.push(fromChainage(c, hi));
  return out;
}

export const km = (m: number) => `km ${(m / 1000).toFixed(1)}`;
export const towards = (dir: number) => (dir === 1 ? "towards Agra" : "towards Greater Noida");
