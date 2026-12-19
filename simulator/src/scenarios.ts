/**
 * Scripted demo scenes. Each runs the same traffic twice: once with nobody connected
 * ("without"), once with every vehicle on Kohra Kavach ("with"). Only "with" talks to the core.
 */
import { makeVehicles, type FogBank, type SimVehicle } from "@kohra/shared/traffic";

export interface World {
  vehicles: SimVehicle[];
  /** vehicles that braked hard (stage 1 detector fired) */
  hardBrakes: Set<string>;
}

export interface Ctx {
  /** seconds since the scene started (sim time, pauses with the sim) */
  t: number;
  without: World;
  with: World;
  /** first fog-wall warning received (sim time) */
  fogWarnedAt?: number;
  crashCheckAt?: number;
  helpNotifiedAt?: number;
  crashOkAt?: number;
  /** stop the lead (index 0) vehicle in both worlds */
  stopLead(): void;
  /** crash the lead vehicle in both worlds; only "with" reports it */
  crashLead(): void;
}

export interface Beat {
  at?: number;
  when?: (c: Ctx) => boolean;
  caption?: string | ((c: Ctx) => string);
  do?: (c: Ctx) => void;
  /** pause the sim after this beat */
  end?: boolean;
}

/** One scene placed on the road. */
export interface Staged {
  visibilityM: number;
  fogBank?: FogBank;
  /** road shown on the strips, in chainage */
  window: [number, number];
  traffic(prefix: string): SimVehicle[];
  beats: Beat[];
}

export interface Scenario {
  id: string;
  title: string;
  /** place the scene with its event at chainage `at` */
  stage(at: number): Staged;
}

/**
 * Where scenes are played, in km. Each run takes the next one, so a retake never meets the
 * hazards a previous run left behind (they expire after 10 to 30 minutes). All are well
 * clear of the toll plazas (38.4, 94.9 and 150.1 km), at least 8 km apart, and outside
 * km 57 to 92, where core's end-to-end test runs.
 */
const SLOTS_KM = [12, 20, 28, 48, 56, 106, 114, 122, 130, 138, 158];
const SLOT_KEY = "kohra-sim-slot";
export function nextSlotM(): number {
  const stored = localStorage.getItem(SLOT_KEY);
  // A browser with no history starts somewhere random, so two fresh browsers rarely share a slot.
  const prev = stored === null ? Math.floor(Math.random() * SLOTS_KM.length) : Number(stored);
  const i = (prev + 1) % SLOTS_KM.length;
  localStorage.setItem(SLOT_KEY, String(i));
  return SLOTS_KM[i]! * 1000;
}
const km = (m: number) => `km ${(m / 1000).toFixed(0)}`;
const lane = (w: World) => w.vehicles.filter((v) => v.dir === 1);
const crashed = (w: World) => lane(w).filter((v) => v.crashed).length;
const crashedText = (n: number) => (n === 0 ? "no crashes" : n === 1 ? "1 vehicle crashed" : `${n} vehicles crashed`);

function oncoming(prefix: string, startM: number): SimVehicle[] {
  return makeVehicles({ count: 6, dir: -1, startChainageM: startM, spacingM: 150, seed: 3, idPrefix: prefix });
}

/** Average speed at which vehicles behind the first four entered the fog. */
export function fogEntryKmh(w: World): number | undefined {
  const xs = lane(w).slice(4).map((v) => v.fogEntryKmh).filter((x): x is number => x !== undefined);
  return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : undefined;
}

export const SCENARIOS: Scenario[] = [
  {
    id: "stop",
    title: "1. A vehicle stops in fog",
    stage: (at) => ({
    visibilityM: 50,
    window: [at - 900, at + 300],
    traffic: (p) => [...makeVehicles({ count: 12, dir: 1, startChainageM: at, spacingM: 60, idPrefix: p }), ...oncoming(p, at - 2000)],
    beats: [
      { at: 0, caption: `Dense fog on the Yamuna Expressway, ${km(at)}. Drivers can see 50 metres.` },
      { at: 6, do: (c) => c.stopLead(), caption: "The vehicle in front stops suddenly." },
      { at: 9, caption: "Without the app, drivers behind see it only at 50 m. With Kohra Kavach, every phone behind it hears a warning within a second." },
      {
        at: 32,
        end: true,
        caption: (c) => `Without the app: ${crashedText(crashed(c.without))}.   With Kohra Kavach: ${crashedText(crashed(c.with))}.`,
      },
    ],
    }),
  },
  {
    id: "fogwall",
    title: "2. A fog wall",
    stage: (at) => ({
    visibilityM: 150,
    fogBank: { fromM: at, toM: at + 2000, visibilityM: 30, kmh: 20 },
    window: [at - 1500, at + 500],
    traffic: (p) => [
      ...makeVehicles({ count: 4, dir: 1, startChainageM: at - 300, spacingM: 60, idPrefix: p }),
      ...makeVehicles({ count: 10, dir: 1, startChainageM: at - 750, spacingM: 70, seed: 11, idPrefix: `${p}b` }),
      ...oncoming(p, at - 3000),
    ],
    beats: [
      { at: 0, caption: `A wall of fog sits across the road at ${km(at)}. Outside it drivers see 150 m; inside, 30 m.` },
      {
        when: (c) => c.fogWarnedAt !== undefined,
        caption: "The first vehicles brake hard as they enter it. Three slowed sharply within 500 m, so the network marks a fog wall and tells traffic up to 3 km back to slow down.",
      },
      {
        at: 70,
        end: true,
        caption: (c) =>
          `Traffic behind entered the fog at ${fogEntryKmh(c.without) ?? "-"} km/h without the app, ${fogEntryKmh(c.with) ?? "-"} km/h with it. ` +
          `Hard braking at the fog: ${c.without.hardBrakes.size} vehicles without, ${c.with.hardBrakes.size} with.`,
      },
    ],
    }),
  },
  {
    id: "crash",
    title: "3. A crash",
    stage: (at) => ({
    visibilityM: 80,
    window: [at - 900, at + 300],
    traffic: (p) => [...makeVehicles({ count: 10, dir: 1, startChainageM: at, spacingM: 80, idPrefix: p }), ...oncoming(p, at - 2000)],
    beats: [
      { at: 0, caption: "Fog, 80 m visibility." },
      { at: 5, do: (c) => c.crashLead(), caption: "A car crashes. The phone feels the impact (over 4 g) and reports it." },
      { when: (c) => c.crashCheckAt !== undefined, caption: "Traffic behind is warned, and the phone asks the driver: Are you OK?" },
      {
        when: (c) => c.helpNotifiedAt !== undefined || c.crashOkAt !== undefined,
        caption: (c) =>
          c.crashOkAt !== undefined
            ? "The driver tapped I'm OK, so nobody is alerted."
            : "No answer in 20 seconds: the highway patrol and the family are emailed, and the phone says help is on the way.",
      },
      { at: 40, end: true, caption: (c) => `Behind the crash: ${crashedText(crashed(c.without) - 1)} without the app, ${crashedText(crashed(c.with) - 1)} with Kohra Kavach.` },
    ],
    }),
  },
];
