/**
 * On-device detection. The phone (or the simulator, standing in for one) decides by itself,
 * so nothing waits on the network. Two stages, both from GPS speed (about 1 fix per second):
 *
 *   Stage 1, "braking ahead": speed falls by >= RULES.brakingDecelMs2 between fixes,
 *            from >= RULES.brakingMinSpeedKmh. Fires 1-2 s after braking starts.
 *   Stage 2, "vehicle stopped": from >= 40 km/h to below 5 km/h within 6 s, then held for
 *            2 fixes (about 1 s). Fires about 1-2 s after the vehicle comes to rest.
 *
 * The raw accelerometer is NOT a braking trigger: phones move in hands, pockets and cup
 * holders, and in Google's smartphone study an accelerometer threshold did worse than chance
 * (ROC-AUC 0.48) while GPS speed reached 0.97. It is used only for crash impacts.
 */
import { RULES } from "./config";

export interface BrakingEvent {
  ts: number;
  speedBeforeKmh: number;
  speedNowKmh: number;
  decelMs2: number;
}

export interface HardStopEvent {
  ts: number;
  speedBeforeKmh: number;
  peakDecelMs2: number;
}

export interface Detection {
  braking?: BrakingEvent;
  stop?: HardStopEvent;
}

type Sample = { ts: number; kmh: number };

const MAX_PLAUSIBLE_DECEL_MS2 = 11;

export class StopDetector {
  private history: Sample[] = [];
  private stopped?: { since: number; samples: number; speedBeforeKmh: number };
  private stopFired = false;
  private lastBrakingTs = -Infinity;

  constructor(private rules = RULES) {}

  /**
   * Feed one GPS fix. Pass `accuracyM` (horizontal accuracy) when known: poor fixes are ignored,
   * because GPS speed glitches are the classic source of false stops.
   */
  push(ts: number, speedKmh: number, accuracyM?: number): Detection {
    const r = this.rules;
    if (accuracyM !== undefined && accuracyM > r.maxGpsAccuracyM) return {};
    const out: Detection = {};

    const prior = this.history.filter((h) => h.ts < ts);
    this.history = [...prior.filter((h) => ts - h.ts <= r.hardStopWindowMs + 2000), { ts, kmh: speedKmh }];

    // ---- Stage 1: hard braking, from consecutive fixes up to 2.5 s apart
    let decel = 0;
    for (const h of prior) {
      const dt = (ts - h.ts) / 1000;
      if (dt >= 0.5 && dt <= 2.5) decel = Math.max(decel, (h.kmh - speedKmh) / 3.6 / dt);
    }
    const recentPeak = Math.max(0, ...prior.filter((h) => ts - h.ts <= 3000).map((h) => h.kmh));
    // Above ~1.1 g no tyre can brake: that is a GPS glitch (impacts belong to the crash detector).
    if (decel > MAX_PLAUSIBLE_DECEL_MS2) decel = 0;
    if (decel >= r.brakingDecelMs2 && recentPeak >= r.brakingMinSpeedKmh && ts - this.lastBrakingTs >= r.brakingCooldownMs) {
      this.lastBrakingTs = ts;
      out.braking = { ts, speedBeforeKmh: Math.round(recentPeak), speedNowKmh: Math.round(speedKmh), decelMs2: round1(decel) };
    }

    // ---- Stage 2: stopped, and held
    if (speedKmh > 20) {
      this.stopped = undefined;
      this.stopFired = false;
    } else if (speedKmh >= r.hardStopStoppedKmh) {
      this.stopped = undefined; // crawling: not a stop
    } else if (!this.stopFired) {
      if (!this.stopped) {
        const peak = Math.max(0, ...prior.filter((h) => ts - h.ts <= r.hardStopWindowMs).map((h) => h.kmh));
        if (peak >= r.hardStopMinSpeedKmh) this.stopped = { since: ts, samples: 0, speedBeforeKmh: Math.round(peak) };
      }
      if (this.stopped) {
        this.stopped.samples++;
        if (this.stopped.samples >= r.hardStopMinSamples && ts - this.stopped.since >= r.hardStopHoldMs) {
          this.stopFired = true;
          out.stop = { ts, speedBeforeKmh: this.stopped.speedBeforeKmh, peakDecelMs2: peakDecel(this.history) };
          this.stopped = undefined;
        }
      }
    }
    return out;
  }
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

function peakDecel(h: Sample[]): number {
  let peak = 0;
  for (let i = 1; i < h.length; i++) {
    const dt = (h[i]!.ts - h[i - 1]!.ts) / 1000;
    if (dt > 0) peak = Math.max(peak, (h[i - 1]!.kmh - h[i]!.kmh) / 3.6 / dt);
  }
  return round1(peak);
}

/** Fires when acceleration magnitude (m/s², gravity removed) exceeds RULES.crashPeakG. 30 s cooldown. */
export class CrashDetector {
  private lastFired = -Infinity;
  constructor(private rules = RULES) {}

  push(ts: number, accelMs2: number): { ts: number; peakG: number } | undefined {
    const g = accelMs2 / 9.81;
    if (g < this.rules.crashPeakG || ts - this.lastFired < 30_000) return;
    this.lastFired = ts;
    return { ts, peakG: round1(g) };
  }
}
