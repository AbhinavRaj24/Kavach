/** Fixed names and thresholds shared by every part. Changes go through Part A. */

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
  /** C: briefing cache. PK cacheKey */
  briefings: "kohra-briefings",
} as const;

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
  /** A hard stop counts only if the vehicle was at least this fast before. */
  hardStopMinSpeedKmh: 40,
  /** ...dropped below this... */
  hardStopStoppedKmh: 5,
  /** ...within this many ms... */
  hardStopWindowMs: 6000,
  /** ...and stayed stopped this long. */
  hardStopHoldMs: 3000,
  /** No hard stops near toll plazas. */
  tollExclusionM: 500,
  /** Speed drop that counts as a sharp slowdown (not a stop). */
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
} as const;

const VOICE_PREFIX = { stopped_vehicle: "stopped", crash: "crash", fog_wall: "fogwall" } as const;

/** Voice pack keys. Part C generates shared/voice/{hi,en}/{key}.mp3 for each. */
export const VOICE_KEYS: string[] = [
  ...(Object.keys(WARN_STEPS_M) as (keyof typeof WARN_STEPS_M)[]).flatMap((h) =>
    WARN_STEPS_M[h].map((m) => `${VOICE_PREFIX[h]}_${m}`),
  ),
  "slow_to_40",
  "slow_to_30",
  "fog_mode_on",
  "fog_mode_off",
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

/** The voice key for a hazard at a distance, e.g. "stopped_500". */
export function voiceKeyFor(hazard: keyof typeof WARN_STEPS_M, distanceM: number): string {
  return `${VOICE_PREFIX[hazard]}_${warnStepFor(hazard, distanceM)}`;
}

/** How long each kind of hazard stays active, in seconds, unless cleared sooner. */
export const HAZARD_TTL_S = { stopped_vehicle: 15 * 60, crash: 30 * 60, fog_wall: 10 * 60 } as const;
