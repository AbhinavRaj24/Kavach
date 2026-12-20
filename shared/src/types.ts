/**
 * Kohra Kavach contracts. Every part builds against these types.
 * Changes go through Part A (core). Do not add messages or events elsewhere.
 *
 * Units: distances in metres, speeds in km/h, timestamps in epoch milliseconds.
 * Chainage: metres along the corridor from the Greater Noida end.
 * Direction: +1 = towards Agra, -1 = towards Greater Noida.
 */

export type Dir = 1 | -1;
export type VehicleKind = "car" | "truck" | "bus" | "bike";
export type Lang = "hi" | "en";
/** hard_braking = stage 1 "braking ahead"; stopped_vehicle = stage 2 */
export type HazardKind = "stopped_vehicle" | "fog_wall" | "crash" | "hard_braking";
export type WarnLevel = "soft" | "strong";
export type FogRisk = "low" | "dense" | "very_dense";

/* ------------------------------------------------------------------ */
/* WebSocket: client -> server (API Gateway routes on `action`)        */
/* ------------------------------------------------------------------ */

export interface JoinMsg {
  action: "join";
  /** vehicle = one real phone; simulator = many virtual vehicles on one connection; dashboard = map view */
  role: "vehicle" | "simulator" | "dashboard";
  vehicleId?: string;
  kind?: VehicleKind;
  lang?: Lang;
  emergencyEmail?: string;
}

export interface PositionFix {
  vehicleId: string;
  ts: number;
  lat: number;
  lon: number;
  speedKmh: number;
  /** degrees clockwise from north; omit if unknown */
  heading?: number;
  kind?: VehicleKind;
}

export interface PosMsg extends PositionFix {
  action: "pos";
}

/** Simulator only: many vehicles in one message. */
export interface PosBatchMsg {
  action: "pos_batch";
  items: PositionFix[];
}

export interface HardStopMsg {
  action: "hardstop";
  vehicleId: string;
  ts: number;
  lat: number;
  lon: number;
  speedBeforeKmh: number;
  peakDecelMs2: number;
}

/** Stage 1: the phone saw a big drop in GPS speed. */
export interface BrakingMsg {
  action: "braking";
  vehicleId: string;
  ts: number;
  lat: number;
  lon: number;
  speedBeforeKmh: number;
  speedNowKmh: number;
  decelMs2: number;
}

export interface CrashMsg {
  action: "crash";
  vehicleId: string;
  ts: number;
  lat: number;
  lon: number;
  peakG: number;
}

export interface CrashOkMsg {
  action: "crash_ok";
  vehicleId: string;
  crashId: string;
}

export interface AckMsg {
  action: "ack";
  vehicleId: string;
  warningId: string;
  receivedTs: number;
}

export interface PingMsg {
  action: "ping";
  ts: number;
}

export type ClientMsg =
  | JoinMsg
  | PosMsg
  | PosBatchMsg
  | HardStopMsg
  | BrakingMsg
  | CrashMsg
  | CrashOkMsg
  | AckMsg
  | PingMsg;

/* ------------------------------------------------------------------ */
/* WebSocket: server -> vehicle (or simulator, addressed by vehicleId) */
/* ------------------------------------------------------------------ */

export interface WarningMsg {
  type: "warning";
  vehicleId: string;
  warningId: string;
  hazardId: string;
  hazard: HazardKind;
  distanceM: number;
  suggestedKmh?: number;
  /** hard_braking only: "strong" when the braking was very hard or a second vehicle braked nearby */
  level?: WarnLevel;
  /** key into the voice pack, e.g. "stopped_500" */
  voiceKey: string;
  /** when the hazard was detected (on the source phone) */
  sourceTs: number;
  /** when the server sent this warning */
  sentTs: number;
}

export interface CrashCheckMsg {
  type: "crash_check";
  vehicleId: string;
  crashId: string;
}

/**
 * The vehicle entered (on) or left (off) a stretch with dense fog forecast. Voice keys
 * `fog_mode_on` / `fog_mode_off`. The stretch fields are set when on.
 */
export interface FogModeMsg {
  type: "fog_mode";
  vehicleId: string;
  on: boolean;
  reason: string;
  fromM?: number;
  toM?: number;
  visibilityM?: number;
  risk?: FogRisk;
  suggestedKmh?: number;
}

/** The driver didn't answer the crash check: patrol (and family) have been emailed. Voice key `help_notified`. */
export interface HelpNotifiedMsg {
  type: "help_notified";
  vehicleId: string;
  crashId: string;
  notified: string[];
}

export type ServerToVehicleMsg = WarningMsg | CrashCheckMsg | FogModeMsg | HelpNotifiedMsg;

/* ------------------------------------------------------------------ */
/* WebSocket: server -> any client                                     */
/* ------------------------------------------------------------------ */

export interface JoinedMsg {
  type: "joined";
  role: JoinMsg["role"];
  vehicleId?: string;
  serverTs: number;
}

export interface PongMsg {
  type: "pong";
  ts: number;
  serverTs: number;
}

export interface ErrorMsg {
  type: "error";
  message: string;
}

/* ------------------------------------------------------------------ */
/* WebSocket: server -> dashboard                                      */
/* ------------------------------------------------------------------ */

export interface VehicleState {
  vehicleId: string;
  kind: VehicleKind;
  sim: boolean;
  lat: number;
  lon: number;
  chainageM: number;
  dir: Dir;
  speedKmh: number;
  ts: number;
}

/** Sent whenever positions arrive. Carries only the vehicles that changed: merge by vehicleId. */
export interface PositionsMsg {
  type: "positions";
  ts: number;
  vehicles: VehicleState[];
}

export interface EventMsg {
  type: "event";
  event: KohraEvent;
}

export type ServerMsg =
  | ServerToVehicleMsg
  | JoinedMsg
  | PongMsg
  | ErrorMsg
  | PositionsMsg
  | EventMsg;

/* ------------------------------------------------------------------ */
/* EventBridge: bus `kohra-bus`. detail-type = the key below.          */
/* ------------------------------------------------------------------ */

export interface EventDetails {
  /** source: kohra.core */
  HardStopConfirmed: {
    hazardId: string;
    vehicleId: string;
    ts: number;
    lat: number;
    lon: number;
    chainageM: number;
    dir: Dir;
    speedBeforeKmh: number;
  };
  /** source: kohra.core. Stage 1 "braking ahead"; upgraded to HardStopConfirmed if the vehicle stops. */
  HardBraking: {
    hazardId: string;
    vehicleId: string;
    ts: number;
    lat: number;
    lon: number;
    chainageM: number;
    dir: Dir;
    decelMs2: number;
    level: WarnLevel;
  };
  /** source: kohra.core */
  SharpSlowdown: {
    vehicleId: string;
    ts: number;
    lat: number;
    lon: number;
    chainageM: number;
    dir: Dir;
    fromKmh: number;
    toKmh: number;
  };
  /** source: kohra.core */
  WarningsSent: {
    hazardId: string;
    recipients: number;
    p50LatencyMs: number;
    maxLatencyMs: number;
  };
  /** source: kohra.core */
  CrashSuspected: {
    crashId: string;
    vehicleId: string;
    ts: number;
    lat: number;
    lon: number;
    chainageM: number;
    dir: Dir;
    peakG: number;
    emergencyEmail?: string;
  };
  /** source: kohra.core */
  CrashDriverResponded: {
    crashId: string;
    vehicleId: string;
    ok: true;
  };
  /** source: kohra.ops */
  FogWallDetected: {
    wallId: string;
    dir: Dir;
    chainageStartM: number;
    chainageEndM: number;
    suggestedKmh: number;
    vehicleCount: number;
    ts: number;
  };
  /** source: kohra.ops */
  CrashEscalated: {
    crashId: string;
    vehicleId: string;
    lat: number;
    lon: number;
    notified: string[];
  };
  /** source: kohra.ops or kohra.ai. Core delivers `message` over the WebSocket. */
  SendToVehicle: {
    vehicleId: string;
    message: ServerToVehicleMsg;
  };
  /** source: kohra.ai */
  FogRiskUpdated: {
    validUntil: number;
    segments: FogRiskSegment[];
  };
}

export interface FogRiskSegment {
  dir: Dir;
  fromM: number;
  toM: number;
  visibilityM: number;
  risk: FogRisk;
}

/**
 * Part C: the forecast job's output, one item in the briefings table under FORECAST_ITEM_KEY.
 * The briefing reads it; FogRiskUpdated carries only the current hour.
 */
export interface ForecastItem {
  cacheKey: string;
  /** epoch ms */
  generatedAt: number;
  /** "open-meteo", "open-meteo+demo" or "demo" (Open-Meteo unreachable) */
  source: string;
  /** next 12 hours; t = start of the hour, epoch ms. Stretches without data have no segment. */
  hours: { t: number; segments: FogRiskSegment[] }[];
  ttl: number;
}

export type EventType = keyof EventDetails;

export const EVENT_SOURCE: Record<EventType, "kohra.core" | "kohra.ops" | "kohra.ai" | "kohra.ops|kohra.ai"> = {
  HardStopConfirmed: "kohra.core",
  HardBraking: "kohra.core",
  SharpSlowdown: "kohra.core",
  WarningsSent: "kohra.core",
  CrashSuspected: "kohra.core",
  CrashDriverResponded: "kohra.core",
  FogWallDetected: "kohra.ops",
  CrashEscalated: "kohra.ops",
  SendToVehicle: "kohra.ops|kohra.ai",
  FogRiskUpdated: "kohra.ai",
};

/** One bus event as dashboards receive it. */
export type KohraEvent = {
  [K in EventType]: { type: K; source: string; time: string; detail: EventDetails[K] };
}[EventType];

/* ------------------------------------------------------------------ */
/* HTTP APIs                                                           */
/* ------------------------------------------------------------------ */

/** Part C: POST /briefing */
export interface BriefingRequest {
  dir: Dir;
  /** epoch ms */
  departAt: number;
  lang: Lang;
}

export interface BriefingResponse {
  text: string;
  audioUrl?: string;
  segments: FogRiskSegment[];
  /** every claim in `text` maps to one of these: a forecast segment id or an incident id */
  sources: string[];
}

/** Part C, stretch: POST /visibility (body: image/jpeg) */
export interface VisibilityResponse {
  visibilityM: number;
  confidence: number;
}
