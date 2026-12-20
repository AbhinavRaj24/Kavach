/** Fixed names and thresholds shared by every part. Changes go through Part A. */
import type { FogRisk, WarnLevel } from "./types";

export const AWS_REGION = "ap-south-1";
export const AWS_PROFILE = "kohra";

export const BUS_NAME = "kohra-bus";

export const TABLES = {
  /** A: live vehicle positions. PK vehicleId; GSI byDir (dir N, chainageM N) */
  vehicles: "kohra-vehicles",
  /** A: active hazards. PK hazardId */
  hazards: "kohra-hazards",
  /** A: WebSocket connections. PK connectionId; GSI byRole (role S) */
  connections: "kohra-connections",
  /** B: crashes and fog walls, kept for history. PK incidentId */
  incidents: "kohra-incidents",
  /** C: briefing cache, plus the latest forecast (cacheKey FORECAST_ITEM_KEY). PK cacheKey */
  briefings: "kohra-briefings",
  /** A: the fog risk now in force, from the last FogRiskUpdated (one item, id "current"). PK id */
  fogRisk: "kohra-fogrisk",
} as const;

/** The forecast job's hourly forecast in the briefings table (shape: ForecastItem). */
export const FORECAST_ITEM_KEY = "forecast#latest";

/** SSM Parameter Store keys. Each stack writes its own. */
export const SSM = {
  wsUrl: "/kohra/wsUrl",
  briefingUrl: "/kohra/briefingUrl",
  dashboardUserPoolId: "/kohra/dashboard/userPoolId",
  dashboardUserPoolClientId: "/kohra/dashboard/userPoolClientId",
} as const;

/** Local mock WebSocket server (shared/src/mock/mock-ws-server.ts). */
export const MOCK_WS_URL = "ws://localhost:8787";

export const RULES = {
  /* Stage 2, "vehicle stopped". The phone fires when all of these hold: */
  /** it was at least this fast within hardStopWindowMs before stopping... */
  hardStopMinSpeedKmh: 40,
  /** ...dropped below this... */
  hardStopStoppedKmh: 5,
  /** ...within this many ms... */
  hardStopWindowMs: 6000,
  /** ...and stayed stopped this long, over at least hardStopMinSamples GPS fixes (2 fixes at 1 Hz). */
  hardStopHoldMs: 1000,
  hardStopMinSamples: 2,
  /** No hard stops near toll plazas. */
  tollExclusionM: 500,

  /* Stage 1, "braking ahead". From GPS speed only: the raw accelerometer is not a trigger. */
  /** Deceleration between GPS fixes that counts as hard braking (about 0.46 g; vendors use 0.3-0.4 g, research 0.5 g). */
  brakingDecelMs2: 4.5,
  /** At or above this, the warning is "strong" on its own (about 0.6 g). */
  brakingStrongDecelMs2: 6,
  /** Braking counts only from at least this speed. */
  brakingMinSpeedKmh: 50,
  /** Vehicles brake for toll plazas well before them. */
  brakingTollExclusionM: 1000,
  /** One braking report per vehicle per this long. */
  brakingCooldownMs: 15000,
  /** A second vehicle braking within this distance and time makes the warning "strong". */
  brakingCorroborateM: 300,
  brakingCorroborateMs: 30000,
  /** Warn only vehicles this close behind a braking vehicle. */
  brakingWarnRangeM: 300,

  /** Ignore GPS fixes less accurate than this (horizontal, metres). Browsers do not expose speed accuracy. */
  maxGpsAccuracyM: 25,

  /** Speed drop that counts as a sharp slowdown (not a stop), for fog-wall detection. */
  sharpSlowdownDropKmh: 30,
  /** Impact threshold for a suspected crash. */
  crashPeakG: 4,
  /** Warn vehicles up to this far behind a stopped vehicle or crash. */
  warnRangeM: 2000,
  /** Warn vehicles up to this far behind a fog wall. */
  fogWallWarnRangeM: 3000,
  /** A position further than this from the road is not on the corridor. */
  maxOffsetM: 80,
  /** Crash flow: wait this long for "I'm OK" before escalating. */
  crashCheckWaitMs: 20000,
} as const;

/** Distance steps (m) at which a warning is (re)announced as a vehicle closes in. */
export const WARN_STEPS_M = {
  stopped_vehicle: [1500, 1000, 700, 500, 300, 200, 100],
  crash: [1000, 500, 200],
  fog_wall: [3000, 2000, 1000],
  hard_braking: [300, 150],
} as const;

const VOICE_PREFIX = { stopped_vehicle: "stopped", crash: "crash", fog_wall: "fogwall", hard_braking: "braking" } as const;

/** Voice pack keys. Part C generates shared/voice/{hi,en}/{key}.mp3 for each. */
export const VOICE_KEYS: string[] = [
  ...(Object.keys(WARN_STEPS_M) as (keyof typeof WARN_STEPS_M)[]).flatMap((h) =>
    WARN_STEPS_M[h].map((m) => `${VOICE_PREFIX[h]}_${m}`),
  ),
  // "Hard braking ahead, slow down now": braking ahead, strong level
  ...WARN_STEPS_M.hard_braking.map((m) => `braking_strong_${m}`),
  "slow_to_40",
  "slow_to_30",
  "fog_mode_on",
  "fog_mode_off",
  "kavach_on",
  "are_you_ok",
  "help_notified",
];

/**
 * The step to announce at a distance: the largest step <= distance (clamped to the smallest).
 * It always errs on the side of "closer than you think".
 */
export function warnStepFor(hazard: keyof typeof WARN_STEPS_M, distanceM: number): number {
  const steps = [...WARN_STEPS_M[hazard]].sort((a, b) => b - a);
  return steps.find((s) => s <= distanceM) ?? steps[steps.length - 1]!;
}

/** The voice key for a hazard at a distance, e.g. "stopped_500" or "braking_strong_300". */
export function voiceKeyFor(hazard: keyof typeof WARN_STEPS_M, distanceM: number, level: WarnLevel = "soft"): string {
  const prefix = hazard === "hard_braking" && level === "strong" ? "braking_strong" : VOICE_PREFIX[hazard];
  return `${prefix}_${warnStepFor(hazard, distanceM)}`;
}

/** How long each kind of hazard stays active, in seconds, unless cleared sooner. */
export const HAZARD_TTL_S = { stopped_vehicle: 15 * 60, crash: 30 * 60, fog_wall: 10 * 60, hard_braking: 45 } as const;

/**
 * Fog risk from forecast visibility. IMD calls 200-500 m "moderate" and under 200 m "dense"
 * fog; at expressway speeds both need fog mode, so "dense" starts at 500 m here.
 */
export const FOG = {
  denseBelowM: 500,
  veryDenseBelowM: 200,
  /** The forecast samples the corridor every this many metres. */
  sampleEveryM: 10_000,
  /** Speed advice in fog mode. */
  denseKmh: 60,
  veryDenseKmh: 40,
} as const;

export function riskFor(visibilityM: number): FogRisk {
  return visibilityM < FOG.veryDenseBelowM ? "very_dense" : visibilityM < FOG.denseBelowM ? "dense" : "low";
}
