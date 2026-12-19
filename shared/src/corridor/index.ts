/**
 * The demo corridor: Yamuna Expressway, Greater Noida (chainage 0) to Agra (~165 km).
 * Geometry is the Agra-bound carriageway from OpenStreetMap; the other carriageway
 * runs alongside within a few tens of metres, so one centre line serves both directions.
 */
import data from "./yamuna.json";
import type { Dir } from "../types";

type LonLat = [number, number];

const R = 6371000;
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

const points = data.points as LonLat[];

/** Cumulative distance (m) at each point. */
const cum: number[] = [0];
for (let i = 1; i < points.length; i++) cum.push(cum[i - 1]! + haversineM(points[i - 1]!, points[i]!));

export const corridor = {
  name: data.name,
  from: data.from,
  to: data.to,
  lengthM: cum[cum.length - 1]!,
  points,
  tollPlazas: data.tollPlazasM as { name: string; chainageM: number }[],
} as const;

export function haversineM(a: LonLat, b: LonLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Bearing (deg, clockwise from north) from a to b. */
function bearing(a: LonLat, b: LonLat): number {
  const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1]));
  const x =
    Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) -
    Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Project a position onto the corridor.
 * Returns chainage (m from Greater Noida) and offset (m from the centre line).
 * Treat offsetM > RULES.maxOffsetM as "not on the corridor".
 */
export function toChainage(lat: number, lon: number): { chainageM: number; offsetM: number } {
  // Local equirectangular projection around the query point: accurate to well under a metre at this scale.
  const kx = Math.cos(toRad(lat)) * ((Math.PI * R) / 180);
  const ky = (Math.PI * R) / 180;
  let best = { chainageM: 0, offsetM: Infinity };
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const ax = (a[0] - lon) * kx, ay = (a[1] - lat) * ky;
    const bx = (b[0] - lon) * kx, by = (b[1] - lat) * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const px = ax + t * dx, py = ay + t * dy;
    const d = Math.hypot(px, py);
    if (d < best.offsetM) best = { chainageM: cum[i]! + t * (cum[i + 1]! - cum[i]!), offsetM: d };
  }
  return best;
}

function segmentAt(chainageM: number): number {
  const c = Math.max(0, Math.min(corridor.lengthM, chainageM));
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! <= c) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Position on the corridor at a chainage, with the road's bearing in the +1 direction. */
export function fromChainage(chainageM: number): { lat: number; lon: number; bearingDeg: number } {
  const c = Math.max(0, Math.min(corridor.lengthM, chainageM));
  const i = segmentAt(c);
  const a = points[i]!, b = points[i + 1] ?? points[i]!;
  const segLen = cum[i + 1]! - cum[i]! || 1;
  const t = (c - cum[i]!) / segLen;
  return { lon: a[0] + t * (b[0] - a[0]), lat: a[1] + t * (b[1] - a[1]), bearingDeg: bearing(a, b) };
}

/** Direction of travel from a heading: +1 if roughly along the road towards Agra, else -1. */
export function dirFromHeading(chainageM: number, headingDeg: number): Dir {
  const road = fromChainage(chainageM).bearingDeg;
  const diff = Math.abs(((headingDeg - road + 540) % 360) - 180);
  return diff <= 90 ? 1 : -1;
}

/** Direction of travel from two chainages over time. Returns undefined if barely moved. */
export function dirFromMovement(prevChainageM: number, chainageM: number, minMoveM = 5): Dir | undefined {
  const d = chainageM - prevChainageM;
  if (Math.abs(d) < minMoveM) return undefined;
  return d > 0 ? 1 : -1;
}

/** Distance (m) from a vehicle to a point ahead of it. Negative means the point is behind. */
export function distanceAhead(vehicleChainageM: number, pointChainageM: number, dir: Dir): number {
  return (pointChainageM - vehicleChainageM) * dir;
}

/** Chainage range [min, max] of the stretch up to `rangeM` behind a point, for traffic moving in `dir`. */
export function upstreamRange(pointChainageM: number, dir: Dir, rangeM: number): [number, number] {
  return dir === 1 ? [pointChainageM - rangeM, pointChainageM] : [pointChainageM, pointChainageM + rangeM];
}

export function nearTollPlaza(chainageM: number, withinM: number): boolean {
  return corridor.tollPlazas.some((t) => Math.abs(t.chainageM - chainageM) <= withinM);
}
