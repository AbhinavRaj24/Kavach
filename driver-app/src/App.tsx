/**
 * Driver app (Part A). Voice only while moving: one big number on screen, nothing to read or tap.
 *
 * Two modes:
 * - Real GPS: the phone's own position and speed.
 * - Demo: the phone is a virtual vehicle on the Yamuna Expressway (choose km and speed), driven
 *   by the same traffic model as the simulator. "Brake hard" makes it the stopping vehicle.
 *   This is how phones on a table stand in for vehicles on a highway.
 *   Shortcut: ?demo&km=61.5&kmh=70&lang=en
 *
 * Detection is on the phone, from GPS-rate speed samples (see @kohra/shared/detect):
 * stage 1 "braking ahead", stage 2 "vehicle stopped". The accelerometer is used only for crashes.
 */
import { useEffect, useRef, useState } from "react";
import { MOCK_WS_URL, RULES, type BriefingResponse, type ClientMsg, type Dir, type FogModeMsg, type Lang, type ServerMsg, type WarningMsg } from "@kohra/shared";
import { corridor, fromChainage, haversineM } from "@kohra/shared/corridor";
import { CrashDetector, StopDetector } from "@kohra/shared/detect";
import { step, type SimVehicle } from "@kohra/shared/traffic";

const WS_URL: string = import.meta.env.VITE_WS_URL || MOCK_WS_URL;
const BRIEFING_URL: string | undefined = import.meta.env.VITE_BRIEFING_URL || undefined;
const params = new URLSearchParams(location.search);

function vehicleId(demo: boolean): string {
  // Demo vehicles are per tab, so several tabs on one laptop are separate vehicles.
  const store = demo ? sessionStorage : localStorage;
  const key = demo ? "kohra.demoVehicleId" : "kohra.vehicleId";
  let id = store.getItem(key);
  if (!id) store.setItem(key, (id = `${demo ? "demo" : "phone"}-${crypto.randomUUID().slice(0, 6)}`));
  return id;
}

/* ---------------- voice ---------------- */

type Manifest = Partial<Record<Lang, Record<string, { text: string; file: string }>>>;
let manifest: Manifest | undefined;
fetch("/manifest.json")
  .then((r) => (r.ok ? r.json() : undefined))
  .then((m) => (manifest = m))
  .catch(() => undefined);

const audio = new Audio();

function speakText(text: string, lang: Lang) {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === "hi" ? "hi-IN" : "en-IN";
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

/** Play a voice-pack clip (Polly); fall back to the browser's speech. */
function say(key: string, lang: Lang, fallback: string) {
  const entry = manifest?.[lang]?.[key];
  if (entry) {
    audio.src = `/${entry.file}`;
    audio.play().catch(() => speakText(fallback, lang));
  } else speakText(fallback, lang);
}

const LABEL: Record<WarningMsg["hazard"], [string, string]> = {
  stopped_vehicle: ["Vehicle stopped", "गाड़ी रुकी है"],
  crash: ["Crash", "दुर्घटना"],
  fog_wall: ["Thick fog", "घना कोहरा"],
  hard_braking: ["Vehicles braking", "आगे गाड़ियाँ ब्रेक लगा रही हैं"],
};

function phrase(w: WarningMsg, lang: Lang): string {
  const hi = lang === "hi";
  if (w.hazard === "hard_braking" && w.level === "strong")
    return hi ? `आगे तेज़ ब्रेक, ${w.distanceM} मीटर। अभी धीरे करें।` : `Hard braking ahead, ${w.distanceM} metres. Slow down now.`;
  const [en, hin] = LABEL[w.hazard];
  const slow = w.suggestedKmh ? (hi ? ` ${w.suggestedKmh} की रफ़्तार से चलें।` : ` Slow to ${w.suggestedKmh}.`) : "";
  return hi ? `${hin}, ${w.distanceM} मीटर आगे।${slow}` : `${en}, ${w.distanceM} metres ahead.${slow}`;
}

function headline(w: WarningMsg): string {
  if (w.hazard === "hard_braking") return w.level === "strong" ? "Hard braking ahead" : "Vehicles braking ahead";
  return `${LABEL[w.hazard][0]} ahead`;
}

function colour(w?: WarningMsg): string {
  if (!w) return "#111";
  if (w.hazard === "hard_braking" && w.level !== "strong") return "#8a5a00";
  return "#7a1010";
}

/* ---------------- app ---------------- */

interface Setup {
  demo: boolean;
  km: number;
  kmh: number;
  dir: Dir;
  lang: Lang;
  /** Family contact for the crash flow: emailed if the driver doesn't answer "Are you OK?". */
  emergencyEmail: string;
}

const EMAIL_KEY = "kohra-emergency-email";

export function App() {
  const [setup, setSetup] = useState<Setup>({
    demo: params.has("demo"),
    km: Number(params.get("km") ?? 61.5),
    kmh: Number(params.get("kmh") ?? 70),
    dir: params.get("dir") === "-1" ? -1 : 1,
    lang: params.get("lang") === "en" ? "en" : "hi",
    emergencyEmail: localStorage.getItem(EMAIL_KEY) ?? "",
  });
  const [started, setStarted] = useState(false);

  async function start() {
    // iOS: motion sensors and audio need a tap first.
    const DME = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
    await DME.requestPermission?.().catch(() => undefined);
    audio.src = "data:audio/mp3;base64,";
    audio.play().catch(() => undefined);
    if (setup.emergencyEmail) localStorage.setItem(EMAIL_KEY, setup.emergencyEmail.trim());
    else localStorage.removeItem(EMAIL_KEY);
    say("kavach_on", setup.lang, setup.lang === "hi" ? "कोहरा कवच चालू है।" : "Kohra Kavach is on.");
    setStarted(true);
  }

  if (!started) return <SetupScreen setup={setup} onChange={setSetup} onStart={start} />;
  return <Drive setup={setup} />;
}

function SetupScreen({ setup, onChange, onStart }: { setup: Setup; onChange: (s: Setup) => void; onStart: () => void }) {
  const set = (p: Partial<Setup>) => onChange({ ...setup, ...p });
  return (
    <main style={styles.main}>
      <h1 style={{ fontSize: 40, margin: 0 }}>Kohra Kavach</h1>
      <p style={{ fontSize: 18, maxWidth: 360, margin: 0 }}>Spoken warnings from the vehicles ahead of you in fog. Keep your eyes on the road.</p>
      <div style={styles.row}>
        <button style={setup.lang === "hi" ? styles.on : styles.off} onClick={() => set({ lang: "hi" })}>
          हिन्दी
        </button>
        <button style={setup.lang === "en" ? styles.on : styles.off} onClick={() => set({ lang: "en" })}>
          English
        </button>
      </div>
      <div style={styles.row}>
        <button style={!setup.demo ? styles.on : styles.off} onClick={() => set({ demo: false })}>
          Real GPS
        </button>
        <button style={setup.demo ? styles.on : styles.off} onClick={() => set({ demo: true })}>
          Demo vehicle
        </button>
      </div>
      {setup.demo && (
        <div style={{ ...styles.row, flexDirection: "column", gap: 10, fontSize: 18 }}>
          <label>
            Start at km <input style={styles.input} type="number" step={0.1} value={setup.km} onChange={(e) => set({ km: Number(e.target.value) })} /> of{" "}
            {(corridor.lengthM / 1000).toFixed(0)}
          </label>
          <label>
            Speed <input style={styles.input} type="number" step={5} value={setup.kmh} onChange={(e) => set({ kmh: Number(e.target.value) })} /> km/h
          </label>
          <label>
            <select style={styles.input} value={setup.dir} onChange={(e) => set({ dir: Number(e.target.value) as Dir })}>
              <option value={1}>towards Agra</option>
              <option value={-1}>towards Greater Noida</option>
            </select>
          </label>
        </div>
      )}
      <label style={{ fontSize: 16, display: "flex", flexDirection: "column", gap: 6, alignItems: "center" }}>
        Family email for crash alerts (optional)
        <input
          style={{ ...styles.input, width: 260 }}
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="family@example.com"
          value={setup.emergencyEmail}
          onChange={(e) => set({ emergencyEmail: e.target.value })}
        />
      </label>
      <button style={styles.big} onClick={onStart}>
        Start drive
      </button>
      <Briefing lang={setup.lang} dir={setup.dir} />
    </main>
  );
}

/* ---------------- pre-trip briefing (Part C: POST /briefing) ---------------- */

const LEAVE_IN_H = [0, 1, 2, 3];

function Briefing({ lang, dir: initialDir }: { lang: Lang; dir: Dir }) {
  const [dir, setDir] = useState<Dir>(initialDir);
  const [leaveInH, setLeaveInH] = useState(0);
  const [state, setState] = useState<{ status: "idle" | "loading" | "done" | "error"; brief?: BriefingResponse; error?: string }>({ status: "idle" });
  const hi = lang === "hi";
  if (!BRIEFING_URL) return null;

  async function load() {
    setState({ status: "loading" });
    try {
      const res = await fetch(BRIEFING_URL!, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dir, departAt: Date.now() + leaveInH * 3600_000, lang }),
      });
      if (!res.ok) throw new Error(res.status === 501 ? (hi ? "ब्रीफ़िंग जल्द आ रही है" : "The briefing service is being set up") : `HTTP ${res.status}`);
      const brief = (await res.json()) as BriefingResponse;
      setState({ status: "done", brief });
      if (brief.audioUrl) {
        audio.src = brief.audioUrl;
        audio.play().catch(() => undefined);
      }
    } catch (e) {
      setState({ status: "error", error: e instanceof Error ? e.message : String(e) });
    }
  }

  const dense = (state.brief?.segments ?? []).filter((x) => x.risk !== "low" && x.dir === dir);
  return (
    <section style={{ border: "1px solid #444", borderRadius: 12, padding: 16, maxWidth: 420, width: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 20, fontWeight: 700 }}>{hi ? "निकलने से पहले: कोहरे की जानकारी" : "Before you leave: fog briefing"}</div>
      <div style={styles.row}>
        <button style={dir === 1 ? styles.on : styles.off} onClick={() => setDir(1)}>
          {hi ? "आगरा की ओर" : "To Agra"}
        </button>
        <button style={dir === -1 ? styles.on : styles.off} onClick={() => setDir(-1)}>
          {hi ? "ग्रेटर नोएडा की ओर" : "To Greater Noida"}
        </button>
      </div>
      <div style={{ ...styles.row, flexWrap: "wrap" }}>
        {LEAVE_IN_H.map((h) => (
          <button key={h} style={{ ...(leaveInH === h ? styles.on : styles.off), fontSize: 15, padding: "6px 12px" }} onClick={() => setLeaveInH(h)}>
            {h === 0 ? (hi ? "अभी" : "Now") : hi ? `${h} घंटे बाद` : `In ${h} h`}
          </button>
        ))}
      </div>
      <button style={{ ...styles.on, fontSize: 18 }} onClick={load} disabled={state.status === "loading"}>
        {state.status === "loading" ? (hi ? "ला रहे हैं…" : "Getting briefing…") : hi ? "ब्रीफ़िंग सुनें" : "Get briefing"}
      </button>
      {state.status === "error" && <div style={{ fontSize: 15, color: "#f9a" }}>{state.error}</div>}
      {state.brief && (
        <>
          <div style={{ fontSize: 17, textAlign: "left", lineHeight: 1.45 }}>{state.brief.text}</div>
          {dense.length > 0 && (
            <ul style={{ textAlign: "left", fontSize: 15, margin: 0, paddingLeft: 20 }}>
              {dense.map((x) => (
                <li key={`${x.fromM}-${x.toM}`}>
                  km {Math.round(x.fromM / 1000)}–{Math.round(x.toM / 1000)}: {x.risk === "very_dense" ? (hi ? "बहुत घना कोहरा" : "very dense fog") : hi ? "घना कोहरा" : "dense fog"}, ~{x.visibilityM} m
                </li>
              ))}
            </ul>
          )}
          {state.brief.audioUrl && (
            <button style={{ ...styles.off, fontSize: 15 }} onClick={() => { audio.src = state.brief!.audioUrl!; audio.play().catch(() => undefined); }}>
              {hi ? "फिर से सुनें" : "Play again"}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function Drive({ setup }: { setup: Setup }) {
  const { lang, demo, emergencyEmail } = setup;
  const [status, setStatus] = useState("connecting");
  // A GPS error shows until the next good fix, then the connection status is back.
  const [gpsError, setGpsError] = useState<string>();
  const [speed, setSpeed] = useState(0);
  const [warning, setWarning] = useState<WarningMsg>();
  /** Fog mode: inside a stretch with dense fog forecast (Part C forecast, switched by core). */
  const [fog, setFog] = useState<FogModeMsg>();
  const [crashId, setCrashId] = useState<string>();
  /** When "Are you OK?" was asked: the screen counts down to the patrol alert. */
  const [crashAskedAt, setCrashAskedAt] = useState(0);
  /** Escalated crash: patrol (and family) were emailed because nobody answered "Are you OK?". */
  const [help, setHelp] = useState<{ crashId: string; notified: string[] }>();
  const [note, setNote] = useState("");
  const [, force] = useState(0);
  const ws = useRef<WebSocket | undefined>(undefined);
  const lastFix = useRef<{ lat: number; lon: number; ts: number } | undefined>(undefined);
  const id = useRef(vehicleId(demo));
  const sim = useRef<SimVehicle>({
    vehicleId: id.current,
    kind: "car",
    dir: setup.dir,
    chainageM: setup.km * 1000,
    speedKmh: setup.kmh,
    cruiseKmh: setup.kmh,
    stopping: false,
    crashed: false,
  });

  const send = (m: ClientMsg) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(m));

  // Tick the "Are you OK?" countdown.
  useEffect(() => {
    if (!crashId) return;
    const t = setInterval(() => force((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [crashId]);

  // Keep the screen on while driving.
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    const take = () => navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => undefined);
    take();
    const onVis = () => document.visibilityState === "visible" && take();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      lock?.release();
    };
  }, []);

  useEffect(() => {
    const detector = new StopDetector();
    const crash = new CrashDetector();
    let clearTimer: ReturnType<typeof setTimeout> | undefined;

    /** One position sample: report it and run detection. `gpsSpeed` false = speed derived from distance, too coarse to detect braking. */
    function sample(ts: number, lat: number, lon: number, kmh: number, heading: number | undefined, accuracyM: number | undefined, gpsSpeed: boolean) {
      lastFix.current = { lat, lon, ts };
      setSpeed(kmh);
      send({ action: "pos", vehicleId: id.current, ts, lat, lon, speedKmh: kmh, heading });
      if (!gpsSpeed) return;
      const { braking, stop } = detector.push(ts, kmh, accuracyM);
      if (braking) send({ action: "braking", vehicleId: id.current, ts, lat, lon, speedBeforeKmh: braking.speedBeforeKmh, speedNowKmh: braking.speedNowKmh, decelMs2: braking.decelMs2 });
      if (stop) {
        send({ action: "hardstop", vehicleId: id.current, ts, lat, lon, speedBeforeKmh: stop.speedBeforeKmh, peakDecelMs2: stop.peakDecelMs2 });
        setNote("Your stop was shared with the traffic behind you. Hazard lights on.");
      }
    }

    const sock = new WebSocket(WS_URL);
    ws.current = sock;
    sock.onopen = () => {
      setStatus("connected");
      send({ action: "join", role: "vehicle", vehicleId: id.current, kind: "car", lang, ...(emergencyEmail.trim() ? { emergencyEmail: emergencyEmail.trim() } : {}) });
    };
    sock.onclose = () => setStatus("disconnected");
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.type === "warning") {
        send({ action: "ack", vehicleId: id.current, warningId: m.warningId, receivedTs: Date.now() });
        setWarning(m);
        say(m.voiceKey, lang, phrase(m, lang));
        clearTimeout(clearTimer);
        clearTimer = setTimeout(() => setWarning(undefined), 20_000);
        if (demo) {
          // The virtual driver reacts like the simulator's drivers do.
          const v = sim.current;
          const at = v.chainageM + v.dir * m.distanceM;
          if (v.warnedHazardChainageM === undefined || (at - v.warnedHazardChainageM) * v.dir < 0) {
            v.warnedHazardChainageM = at;
            v.warnedForS = 0;
          }
        }
      } else if (m.type === "fog_mode") {
        setFog(m.on ? m : undefined);
        if (demo && m.on && m.suggestedKmh && m.fromM !== undefined && m.toM !== undefined) {
          // The virtual driver follows the fog mode advice until the end of the stretch.
          const v = sim.current;
          v.slowToKmh = m.suggestedKmh;
          v.slowUntilM = v.dir === 1 ? m.toM : m.fromM;
        }
        if (m.on) say("fog_mode_on", lang, lang === "hi" ? "घने कोहरे का इलाका। फ़ॉग मोड चालू। लो बीम जलाएँ, दूरी बनाए रखें।" : "Dense fog stretch. Fog mode on. Low beam, keep your distance.");
        else say("fog_mode_off", lang, lang === "hi" ? "कोहरे का इलाका ख़त्म। फ़ॉग मोड बंद। सावधान रहें।" : "Leaving the fog stretch. Fog mode off. Stay alert.");
      } else if (m.type === "crash_check") {
        setCrashId(m.crashId);
        setCrashAskedAt(Date.now());
        say("are_you_ok", lang, lang === "hi" ? "क्या आप ठीक हैं? ठीक हैं तो बटन दबाएँ।" : "Are you OK? Tap the button if you are.");
      } else if (m.type === "help_notified") {
        setCrashId(undefined);
        setHelp({ crashId: m.crashId, notified: m.notified });
        say("help_notified", lang, lang === "hi" ? "मदद को सूचना दे दी गई है। हो सके तो गाड़ी में ही रहें।" : "Help has been notified. Stay in your vehicle if it is safe.");
      }
    };

    const cleanups: (() => void)[] = [];

    if (demo) {
      // Virtual vehicle: physics at 10 Hz, "GPS" at 1 Hz like a real phone.
      let tick = 0;
      const timer = setInterval(() => {
        step([sim.current], 0.1, { visibilityM: 50, reactionS: 1.2 });
        if (++tick % 10 === 0) {
          const v = sim.current;
          const p = fromChainage(v.chainageM);
          sample(Date.now(), p.lat, p.lon, Math.round(v.speedKmh * 10) / 10, v.dir === 1 ? p.bearingDeg : (p.bearingDeg + 180) % 360, 5, true);
          force((n) => n + 1);
        }
      }, 100);
      cleanups.push(() => clearInterval(timer));
    } else {
      const watch = navigator.geolocation.watchPosition(
        (p) => {
          const { latitude: lat, longitude: lon, speed: ms, heading, accuracy } = p.coords;
          setGpsError(undefined);
          if (ms !== null) {
            sample(p.timestamp, lat, lon, Math.max(0, ms * 3.6), heading ?? undefined, accuracy, true);
          } else {
            // Some browsers give no speed: derive it for display, but never detect from it.
            const prev = lastFix.current;
            const kmh = prev ? (haversineM([prev.lon, prev.lat], [lon, lat]) / Math.max(0.5, (p.timestamp - prev.ts) / 1000)) * 3.6 : 0;
            sample(p.timestamp, lat, lon, kmh, heading ?? undefined, accuracy, false);
          }
        },
        (err) => setGpsError(err.message || "no signal"),
        { enableHighAccuracy: true, maximumAge: 0 },
      );
      cleanups.push(() => navigator.geolocation.clearWatch(watch));
    }

    const onMotion = (e: DeviceMotionEvent) => {
      const a = e.acceleration;
      if (!a || a.x === null || a.y === null || a.z === null) return;
      const ev = crash.push(Date.now(), Math.hypot(a.x, a.y, a.z));
      const f = lastFix.current;
      if (ev && f) send({ action: "crash", vehicleId: id.current, ts: ev.ts, lat: f.lat, lon: f.lon, peakG: ev.peakG });
    };
    window.addEventListener("devicemotion", onMotion);
    cleanups.push(() => window.removeEventListener("devicemotion", onMotion));

    return () => {
      cleanups.forEach((c) => c());
      clearTimeout(clearTimer);
      sock.close();
    };
  }, []);

  const v = sim.current;
  const crashLeftS = Math.max(0, Math.ceil((crashAskedAt + RULES.crashCheckWaitMs - Date.now()) / 1000));
  const crashLeftFrac = Math.min(1, Math.max(0, (crashAskedAt + RULES.crashCheckWaitMs - Date.now()) / RULES.crashCheckWaitMs));
  return (
    <main style={{ ...styles.main, background: crashId ? "#5a3a00" : help ? "#3a1d5a" : warning ? colour(warning) : fog ? "#1d3047" : colour() }}>
      <div style={{ opacity: 0.8, fontSize: 20 }}>
        {gpsError ? `GPS: ${gpsError}` : status} · {speed.toFixed(0)} km/h{demo ? ` · demo at km ${(v.chainageM / 1000).toFixed(2)}` : ""}
      </div>
      {fog && (
        <div style={{ border: "1px solid #6f9ccf", borderRadius: 10, padding: "8px 14px", fontSize: 17, maxWidth: 380 }}>
          <div style={{ fontWeight: 700 }}>{lang === "hi" ? "फ़ॉग मोड चालू" : "Fog mode on"}</div>
          <div style={{ fontSize: 15, opacity: 0.9 }}>
            {lang === "hi"
              ? `${fog.risk === "very_dense" ? "बहुत घना" : "घना"} कोहरा, km ${Math.round((fog.fromM ?? 0) / 1000)}–${Math.round((fog.toM ?? 0) / 1000)}, दृश्यता ~${fog.visibilityM} m`
              : `${fog.risk === "very_dense" ? "Very dense" : "Dense"} fog forecast, km ${Math.round((fog.fromM ?? 0) / 1000)}–${Math.round((fog.toM ?? 0) / 1000)}, visibility ~${fog.visibilityM} m`}
            {fog.suggestedKmh ? (lang === "hi" ? ` · ${fog.suggestedKmh} से कम रखें` : ` · keep under ${fog.suggestedKmh} km/h`) : ""}
          </div>
        </div>
      )}
      {crashId ? (
        <>
          <div style={{ fontSize: 56, fontWeight: 800, lineHeight: 1.1 }}>{lang === "hi" ? "क्या आप ठीक हैं?" : "Are you OK?"}</div>
          <div
            style={{
              width: 190,
              height: 190,
              borderRadius: "50%",
              background: `conic-gradient(#fff ${crashLeftFrac * 360}deg, rgba(255,255,255,0.18) 0deg)`,
              display: "grid",
              placeItems: "center",
            }}
          >
            <div style={{ width: 164, height: 164, borderRadius: "50%", background: "#5a3a00", display: "grid", placeItems: "center", fontSize: 88, fontWeight: 800 }}>
              {crashLeftS}
            </div>
          </div>
          <div style={{ fontSize: 22, maxWidth: 380 }}>
            {crashLeftS > 0
              ? lang === "hi"
                ? `${crashLeftS} सेकंड में हाईवे पेट्रोल को सूचना दी जाएगी`
                : `Alerting the highway patrol in ${crashLeftS} s`
              : lang === "hi"
                ? "हाईवे पेट्रोल को सूचना दी जा रही है…"
                : "Alerting the highway patrol…"}
          </div>
        </>
      ) : warning ? (
        <>
          <div style={{ fontSize: 112, fontWeight: 800, lineHeight: 1 }}>{warning.distanceM} m</div>
          <div style={{ fontSize: 30 }}>{headline(warning)}</div>
          {warning.suggestedKmh && <div style={{ fontSize: 26 }}>Slow to {warning.suggestedKmh} km/h</div>}
        </>
      ) : (
        <div style={{ fontSize: 26, opacity: 0.8 }}>Listening to the road ahead</div>
      )}
      {crashId && (
        <button
          style={{ ...styles.big, background: "#1d7a32", color: "#fff" }}
          onClick={() => {
            send({ action: "crash_ok", vehicleId: id.current, crashId });
            setCrashId(undefined);
          }}
        >
          I'm OK
        </button>
      )}
      {help && (
        <div style={{ fontSize: 22, maxWidth: 380 }}>
          <div style={{ fontWeight: 700 }}>Help has been notified</div>
          <div style={{ fontSize: 16, opacity: 0.85 }}>{help.notified.join(", ")}. Stay in your vehicle if it is safe.</div>
          <button
            style={{ ...styles.big, background: "#1d7a32", color: "#fff", marginTop: 12 }}
            onClick={() => {
              // A late "I'm OK": ops sends the patrol a follow-up.
              send({ action: "crash_ok", vehicleId: id.current, crashId: help.crashId });
              setHelp(undefined);
            }}
          >
            I'm OK now
          </button>
        </div>
      )}
      {note && <div style={{ fontSize: 16, opacity: 0.8, maxWidth: 360 }}>{note}</div>}
      {demo && (
        <div style={styles.row}>
          <button style={{ ...styles.off, borderColor: "#f55", color: "#f88" }} onClick={() => (v.stopping = true)} disabled={v.stopping}>
            Brake hard
          </button>
          <button
            style={styles.off}
            onClick={() => {
              v.stopping = false;
              v.warnedHazardChainageM = undefined;
              setNote("");
            }}
          >
            Drive on
          </button>
        </div>
      )}
      <div style={{ fontSize: 13, opacity: 0.5, maxWidth: 360 }}>No warning does not mean the road is clear. Slow down, keep your distance, low beam.</div>
    </main>
  );
}

const button = { fontSize: 18, padding: "10px 18px", borderRadius: 10, border: "1px solid #666", background: "transparent", color: "#fff" };
const styles = {
  main: { minHeight: "100vh", margin: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 20, color: "#fff", background: "#111", fontFamily: "system-ui, sans-serif", textAlign: "center", padding: 24, boxSizing: "border-box" },
  big: { fontSize: 32, padding: "24px 48px", borderRadius: 16, border: 0, background: "#f2c200", color: "#111", fontWeight: 700 },
  row: { display: "flex", gap: 10, alignItems: "center", justifyContent: "center" },
  on: { ...button, background: "#f2c200", color: "#111", borderColor: "#f2c200" },
  off: button,
  input: { fontSize: 18, padding: 6, width: 90, background: "#222", color: "#fff", border: "1px solid #555", borderRadius: 6 },
} satisfies Record<string, React.CSSProperties>;
