/** Sample events that match the contracts, for mocks and tests. */
import { fromChainage } from "../corridor";
import { EVENT_SOURCE, type Dir, type EventDetails, type EventType, type KohraEvent } from "../types";

const at = (chainageM: number) => {
  const p = fromChainage(chainageM);
  return { lat: p.lat, lon: p.lon, chainageM };
};

let n = 0;
const id = (p: string) => `${p}-${Date.now().toString(36)}-${(n++).toString(36)}`;

export function sampleDetail<K extends EventType>(type: K, o: { chainageM?: number; dir?: Dir; vehicleId?: string } = {}): EventDetails[K] {
  const chainageM = o.chainageM ?? 62000;
  const dir = o.dir ?? 1;
  const vehicleId = o.vehicleId ?? "sim-a01";
  const ts = Date.now();
  const d: { [T in EventType]: () => EventDetails[T] } = {
    HardStopConfirmed: () => ({ hazardId: id("hz"), vehicleId, ts, ...at(chainageM), dir, speedBeforeKmh: 78 }),
    HardBraking: () => ({ hazardId: id("brake"), vehicleId, ts, ...at(chainageM), dir, decelMs2: 5.2, level: "soft" }),
    SharpSlowdown: () => ({ vehicleId, ts, ...at(chainageM), dir, fromKmh: 82, toKmh: 35 }),
    WarningsSent: () => ({ hazardId: id("hz"), recipients: 6, p50LatencyMs: 410, maxLatencyMs: 870 }),
    CrashSuspected: () => ({ crashId: id("cr"), vehicleId, ts, ...at(chainageM), dir, peakG: 6.2, emergencyEmail: "family@example.com" }),
    CrashDriverResponded: () => ({ crashId: id("cr"), vehicleId, ok: true }),
    FogWallDetected: () => ({ wallId: id("fw"), dir, chainageStartM: chainageM - 400 * dir, chainageEndM: chainageM, suggestedKmh: 40, vehicleCount: 4, ts }),
    CrashEscalated: () => ({ crashId: id("cr"), vehicleId, ...at(chainageM), notified: ["family@example.com", "patrol@example.com"] }),
    SendToVehicle: () => ({ vehicleId, message: { type: "crash_check", vehicleId, crashId: id("cr") } }),
    FogRiskUpdated: () => ({
      validUntil: ts + 30 * 60_000,
      segments: [
        { dir: 1, fromM: 0, toM: 40000, visibilityM: 400, risk: "low" },
        { dir: 1, fromM: 40000, toM: 90000, visibilityM: 120, risk: "dense" },
        { dir: 1, fromM: 90000, toM: 130000, visibilityM: 40, risk: "very_dense" },
        { dir: 1, fromM: 130000, toM: 165000, visibilityM: 150, risk: "dense" },
      ],
    }),
  };
  return d[type]();
}

/** The event as a dashboard receives it over the WebSocket. */
export function sampleEvent<K extends EventType>(type: K, o?: Parameters<typeof sampleDetail>[1]): KohraEvent {
  const source = EVENT_SOURCE[type].split("|")[0]!;
  return { type, source, time: new Date().toISOString(), detail: sampleDetail(type, o) } as KohraEvent;
}
