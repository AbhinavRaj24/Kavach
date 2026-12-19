/**
 * Highway simulator (Part A): virtual vehicles on the Yamuna Expressway.
 *
 * Every run is two copies of the same traffic, drawn one above the other:
 *   Without the app: nobody is connected; drivers see only as far as the fog allows.
 *   With Kohra Kavach: every vehicle is on the network. Positions go to the core, each vehicle
 *                      runs the same detector as a phone, and warned drivers slow down early.
 * The scripted scenes (stop in fog, fog wall, crash) carry captions for the demo video.
 * ?scene=stop|fogwall|crash plays one as soon as the page opens.
 */
import { useEffect, useRef, useState } from "react";
import { MOCK_WS_URL, type ClientMsg, type ServerMsg, type WarningMsg } from "@kohra/shared";
import { corridor, fromChainage } from "@kohra/shared/corridor";
import { step, toFixes, type SimVehicle } from "@kohra/shared/traffic";
import { StopDetector } from "@kohra/shared/detect";
import { Road } from "./Road";
import { SCENARIOS, fogEntryKmh, nextSlotM, type Ctx, type Scenario, type Staged, type World } from "./scenarios";

const WS_URL: string = import.meta.env.VITE_WS_URL || MOCK_WS_URL;
const REACTION_S = 1.2;
const CRASH_CHECK_S = 20;

interface CrashPrompt {
  crashId: string;
  vehicleId: string;
  askedAt: number; // Date.now()
  notified?: string[];
  ok?: boolean;
}

const newPrefix = () => `sim-${(Date.now() % 46656).toString(36).padStart(3, "0")}-`;
const world = (vehicles: SimVehicle[]): World => ({ vehicles, hardBrakes: new Set() });

export function App() {
  const [scenario, setScenario] = useState<Scenario>(SCENARIOS[0]!);
  const [staged, setStaged] = useState<Staged>(() => SCENARIOS[0]!.stage(nextSlotM()));
  const [running, setRunning] = useState(false);
  const [compare, setCompare] = useState(true);
  const [visibilityM, setVisibilityM] = useState(50);
  const [caption, setCaption] = useState("Pick a scene, or press Start.");
  const [status, setStatus] = useState("connecting");
  const [, force] = useState(0);

  const ws = useRef<WebSocket | undefined>(undefined);
  const ctxRef = useRef<Ctx | null>(null);
  ctxRef.current ??= makeCtx(staged);
  const ctx = ctxRef as React.RefObject<Ctx>;
  const beat = useRef(0);
  const detectors = useRef({ without: new Map<string, StopDetector>(), with: new Map<string, StopDetector>() });
  const warnedAt = useRef(new Map<string, number>());
  const lastWarning = useRef(new Map<string, WarningMsg>());
  const prompts = useRef(new Map<string, CrashPrompt>());

  const send = (m: ClientMsg) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m));
  };

  function makeCtx(s: Staged): Ctx {
    const prefix = newPrefix();
    const c: Ctx = {
      t: 0,
      without: world(s.traffic(prefix)),
      with: world(s.traffic(prefix)),
      stopLead() {
        for (const w of [c.without, c.with]) w.vehicles[0]!.stopping = true;
      },
      crashLead() {
        for (const w of [c.without, c.with]) {
          const v = w.vehicles[0]!;
          v.crashed = true;
          v.speedKmh = 0;
        }
        reportCrash(c.with.vehicles[0]!);
      },
    };
    return c;
  }

  function reportCrash(v: SimVehicle) {
    const p = fromChainage(v.chainageM);
    send({ action: "crash", vehicleId: v.vehicleId, ts: Date.now(), lat: p.lat, lon: p.lon, peakG: 6.5 });
  }

  function load(s: Scenario, autoplay: boolean) {
    // Each run goes to the next free stretch of road, away from hazards earlier runs left.
    const st = s.stage(nextSlotM());
    setScenario(s);
    setStaged(st);
    setVisibilityM(st.visibilityM);
    ctx.current = makeCtx(st);
    beat.current = 0;
    detectors.current = { without: new Map(), with: new Map() };
    warnedAt.current.clear();
    lastWarning.current.clear();
    prompts.current.clear();
    setCaption(autoplay ? "" : `${s.title}. Press Start.`);
    setRunning(autoplay);
    force((n) => n + 1);
  }

  // One connection for the "with" world, kept open and re-opened if it drops.
  useEffect(() => {
    let closed = false;
    let retry: number | undefined;
    const connect = () => {
      const sock = new WebSocket(WS_URL);
      ws.current = sock;
      sock.onopen = () => {
        setStatus("connected");
        sock.send(JSON.stringify({ action: "join", role: "simulator" } satisfies ClientMsg));
      };
      sock.onclose = () => {
        setStatus("disconnected, retrying");
        if (!closed) retry = window.setTimeout(connect, 2000);
      };
      sock.onmessage = (e) => onServer(JSON.parse(e.data) as ServerMsg);
    };
    connect();
    // ?scene=stop|fogwall|crash plays a scene as soon as the page opens (handy for recording).
    const autoplay = SCENARIOS.find((x) => x.id === new URLSearchParams(location.search).get("scene"));
    if (autoplay) window.setTimeout(() => load(autoplay, true), 1500);
    return () => {
      closed = true;
      window.clearTimeout(retry);
      ws.current?.close();
    };
  }, []);

  function onServer(m: ServerMsg) {
    const c = ctx.current;
    if (m.type === "warning") {
      const v = c.with.vehicles.find((x) => x.vehicleId === m.vehicleId);
      if (!v) return;
      if (m.hazard === "fog_wall" || m.hazard === "hard_braking") {
        // Advice, not a stop: ease down to the suggested speed until past the hazard.
        const kmh = m.suggestedKmh ?? 40;
        if (v.slowToKmh === undefined || kmh < v.slowToKmh) v.slowToKmh = kmh;
        v.slowUntilM = v.chainageM + v.dir * (m.distanceM + (m.hazard === "fog_wall" ? 2500 : 300));
        if (m.hazard === "fog_wall") c.fogWarnedAt ??= c.t;
      } else {
        // A driver reacts to the nearest hazard they have been told about.
        const at = v.chainageM + v.dir * m.distanceM;
        if (v.warnedHazardChainageM === undefined || (at - v.warnedHazardChainageM) * v.dir < 0) {
          v.warnedHazardChainageM = at;
          v.warnedForS = 0;
        }
      }
      warnedAt.current.set(m.vehicleId, c.t);
      lastWarning.current.set(m.vehicleId, m);
      send({ action: "ack", vehicleId: m.vehicleId, warningId: m.warningId, receivedTs: Date.now() });
    } else if (m.type === "crash_check") {
      if (!c.with.vehicles.some((x) => x.vehicleId === m.vehicleId)) return;
      prompts.current.set(m.crashId, { crashId: m.crashId, vehicleId: m.vehicleId, askedAt: Date.now() });
      c.crashCheckAt ??= c.t;
    } else if (m.type === "help_notified") {
      const p = prompts.current.get(m.crashId);
      if (!p) return;
      p.notified = m.notified;
      c.helpNotifiedAt ??= c.t;
    }
  }

  function answerOk(p: CrashPrompt) {
    send({ action: "crash_ok", vehicleId: p.vehicleId, crashId: p.crashId });
    p.ok = true;
    ctx.current.crashOkAt ??= ctx.current.t;
    force((n) => n + 1);
  }

  // Physics at 10 Hz; detectors, positions and the script at 1 Hz / every tick.
  useEffect(() => {
    if (!running) return;
    let tick = 0;
    const timer = setInterval(() => {
      const c = ctx.current;
      const opts = { visibilityM, reactionS: REACTION_S, fogBank: staged.fogBank };
      step(c.without.vehicles, 0.1, opts);
      for (const id of step(c.with.vehicles, 0.1, opts)) reportCrash(c.with.vehicles.find((v) => v.vehicleId === id)!);
      c.t = Math.round((c.t + 0.1) * 10) / 10;
      tick++;

      if (tick % 10 === 0) {
        const now = Date.now();
        for (const key of ["without", "with"] as const) {
          const w = c[key];
          for (const v of w.vehicles) {
            if (v.crashed) continue;
            let d = detectors.current[key].get(v.vehicleId);
            if (!d) detectors.current[key].set(v.vehicleId, (d = new StopDetector()));
            // The same 1 Hz speed samples a phone's GPS would give.
            const { braking, stop } = d.push(now, v.speedKmh);
            if (braking) w.hardBrakes.add(v.vehicleId);
            if (key !== "with") continue;
            const p = fromChainage(v.chainageM);
            if (braking) send({ action: "braking", vehicleId: v.vehicleId, ts: braking.ts, lat: p.lat, lon: p.lon, speedBeforeKmh: braking.speedBeforeKmh, speedNowKmh: braking.speedNowKmh, decelMs2: braking.decelMs2 });
            if (stop) send({ action: "hardstop", vehicleId: v.vehicleId, ts: stop.ts, lat: p.lat, lon: p.lon, speedBeforeKmh: stop.speedBeforeKmh, peakDecelMs2: stop.peakDecelMs2 });
          }
        }
        send({ action: "pos_batch", items: toFixes(c.with.vehicles, now) });
      }

      // Script. A beat waiting for something that never happens is skipped once a later timed beat is due.
      const beats = staged.beats;
      while (beats[beat.current]?.when && beats.slice(beat.current + 1).some((x) => x.at !== undefined && c.t >= x.at)) beat.current++;
      const b = beats[beat.current];
      if (b && (b.at === undefined || c.t >= b.at) && (!b.when || b.when(c))) {
        b.do?.(c);
        if (b.caption) setCaption(typeof b.caption === "string" ? b.caption : b.caption(c));
        beat.current++;
        if (b.end) setRunning(false);
      }
      force((n) => n + 1);
    }, 100);
    return () => clearInterval(timer);
  }, [running, visibilityM, staged]);

  const c = ctx.current;
  const lead = c.with.vehicles[0]!;
  const win: [number, number] = staged.window;
  const stats = (w: World) => {
    const crashes = w.vehicles.filter((v) => v.dir === 1 && v.crashed).length;
    const fog = staged.fogBank ? ` · entered fog at ${fogEntryKmh(w) ?? "-"} km/h` : "";
    return `${crashes} crashed · ${w.hardBrakes.size} braked hard${fog}`;
  };

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "18px 24px", background: "#141c24", color: "#e6edf2", minHeight: "100vh", boxSizing: "border-box" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <h1 style={{ margin: 0, fontSize: 24 }}>Kohra Kavach · highway simulator</h1>
        <span style={{ fontSize: 13, color: status === "connected" ? "#4cc38a" : "#f5a524" }}>
          {corridor.name} · simulated vehicles · network {status}
        </span>
      </header>

      <nav style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
        {SCENARIOS.map((s) => (
          <button key={s.id} style={s.id === scenario.id ? btnOn : btn} onClick={() => load(s, true)}>
            ▶ {s.title}
          </button>
        ))}
      </nav>

      <p aria-live="polite" style={{ fontSize: 24, lineHeight: 1.35, minHeight: 66, margin: "14px 0 4px", maxWidth: 1100 }}>
        {caption}
      </p>
      <div style={{ fontSize: 13, color: "#9fb0bf" }}>
        t = {c.t.toFixed(0)} s · visibility {visibilityM} m{staged.fogBank ? `, ${staged.fogBank.visibilityM} m inside the fog wall` : ""}
      </div>

      {compare && <Road label="Without the app" tone="off" vehicles={c.without.vehicles} window={win} visibilityM={visibilityM} fogBank={staged.fogBank} t={c.t} stats={stats(c.without)} />}
      <Road label="With Kohra Kavach" tone="on" vehicles={c.with.vehicles} window={win} visibilityM={visibilityM} fogBank={staged.fogBank} warnedAt={warnedAt.current} t={c.t} stats={stats(c.with)} />

      {[...prompts.current.values()].map((p) => {
        const left = Math.max(0, CRASH_CHECK_S - Math.floor((Date.now() - p.askedAt) / 1000));
        return (
          <div key={p.crashId} style={{ marginTop: 14, padding: "10px 14px", borderRadius: 6, background: p.notified ? "#3a1d5a" : p.ok ? "#14402a" : "#5a3a00", display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <strong>{p.vehicleId}</strong>
            {p.ok ? (
              <span>Driver answered: I'm OK.</span>
            ) : p.notified ? (
              <span>No answer. Help notified: {p.notified.join(", ")}.</span>
            ) : (
              <>
                <span>Phone asks "Are you OK?" · {left > 0 ? `${left} s to answer` : "escalating"}</span>
                <button style={btn} onClick={() => answerOk(p)}>
                  Answer "I'm OK"
                </button>
              </>
            )}
          </div>
        );
      })}

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 16 }}>
        <button style={btn} onClick={() => setRunning((r) => !r)}>{running ? "Pause" : "Start"}</button>
        <button style={btn} onClick={() => c.stopLead()} disabled={lead.stopping || lead.crashed}>
          Stop lead vehicle
        </button>
        <button style={btn} onClick={() => c.crashLead()} disabled={lead.crashed}>
          Crash lead vehicle
        </button>
        <button style={btn} onClick={() => load(scenario, false)}>Reset</button>
        <label>
          <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Show "without the app"
        </label>
        <label>
          Visibility {visibilityM} m <input type="range" min={20} max={300} step={10} value={visibilityM} onChange={(e) => setVisibilityM(Number(e.target.value))} />
        </label>
      </div>

      <details style={{ marginTop: 16 }}>
        <summary>Vehicles with Kohra Kavach</summary>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
          <thead>
            <tr>
              <th align="left">vehicle</th>
              <th align="right">km</th>
              <th align="right">km/h</th>
              <th align="left">last warning</th>
              <th align="left">state</th>
            </tr>
          </thead>
          <tbody>
            {c.with.vehicles.map((v) => {
              const w = lastWarning.current.get(v.vehicleId);
              return (
                <tr key={v.vehicleId} style={{ color: v.crashed ? "#f0524f" : undefined }}>
                  <td>
                    {v.vehicleId} ({v.kind}, {v.dir === 1 ? "→ Agra" : "→ Noida"})
                  </td>
                  <td align="right">{(v.chainageM / 1000).toFixed(2)}</td>
                  <td align="right">{v.speedKmh.toFixed(0)}</td>
                  <td>{w ? `${w.voiceKey} (${w.distanceM} m)${w.level === "strong" ? " strong" : ""}` : ""}</td>
                  <td>{v.crashed ? "crashed" : v.stopping ? "stopping" : v.slowToKmh ? `slowing to ${v.slowToKmh}` : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
    </main>
  );
}

const btn: React.CSSProperties = { background: "#2c3b49", color: "#e6edf2", border: "1px solid #3a4b5a", borderRadius: 6, padding: "8px 14px", fontSize: 15, cursor: "pointer" };
const btnOn: React.CSSProperties = { ...btn, background: "#e6edf2", color: "#141c24" };
