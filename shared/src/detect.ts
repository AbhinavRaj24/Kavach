/**
 * On-device detectors. The phone (or the simulator, standing in for one) decides by itself
 * that it has stopped hard or crashed, so nothing waits on the network.
 */
import { RULES } from "./config";

export interface HardStopEvent {
  ts: number;
  speedBeforeKmh: number;
  peakDecelMs2: number;
}

/**
 * Feed it speed samples (about 1 Hz from GPS is enough). It fires once when:
 * the vehicle was at least hardStopMinSpeedKmh within the last hardStopWindowMs,
 * dropped below hardStopStoppedKmh, and stayed below it for hardStopHoldMs.
 * It re-arms once the vehicle is moving again.
 */
export class HardStopDetector {
  private history: { ts: number; kmh: number }[] = [];
  private candidate?: HardStopEvent & { stoppedSince: number };
  private fired = false;

  constructor(private rules = RULES) {}

  push(ts: number, speedKmh: number): HardStopEvent | undefined {
    const r = this.rules;
    this.history.push({ ts, kmh: speedKmh });
    this.history = this.history.filter((h) => ts - h.ts <= r.hardStopWindowMs + r.hardStopHoldMs + 2000);

    if (speedKmh > 20) {
      this.fired = false;
      this.candidate = undefined;
      return;
    }
    if (this.fired) return;

    if (speedKmh < r.hardStopStoppedKmh) {
      if (!this.candidate) {
        const before = this.history.filter((h) => h.ts < ts && ts - h.ts <= r.hardStopWindowMs);
        const peak = before.reduce((m, h) => (h.kmh > m.kmh ? h : m), { ts, kmh: 0 });
        if (peak.kmh < r.hardStopMinSpeedKmh) return;
        this.candidate = { ts, stoppedSince: ts, speedBeforeKmh: Math.round(peak.kmh), peakDecelMs2: peakDecel(this.history) };
      }
      if (ts - this.candidate.stoppedSince >= r.hardStopHoldMs) {
        this.fired = true;
        const { stoppedSince: _, ...ev } = this.candidate;
        this.candidate = undefined;
        return ev;
      }
    } else {
      // Crawling between 5 and 20 km/h: not a stop.
      this.candidate = undefined;
    }
  }
}

function peakDecel(h: { ts: number; kmh: number }[]): number {
  let peak = 0;
  for (let i = 1; i < h.length; i++) {
    const dt = (h[i]!.ts - h[i - 1]!.ts) / 1000;
    if (dt > 0) peak = Math.max(peak, (h[i - 1]!.kmh - h[i]!.kmh) / 3.6 / dt);
  }
  return Math.round(peak * 10) / 10;
}

/** Fires when acceleration magnitude (m/s², gravity removed) exceeds RULES.crashPeakG. 30 s cooldown. */
export class CrashDetector {
  private lastFired = 0;
  constructor(private rules = RULES) {}

  push(ts: number, accelMs2: number): { ts: number; peakG: number } | undefined {
    const g = accelMs2 / 9.81;
    if (g < this.rules.crashPeakG || ts - this.lastFired < 30_000) return;
    this.lastFired = ts;
    return { ts, peakG: Math.round(g * 10) / 10 };
  }
}
