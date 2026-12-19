/**
 * Driver app (Part A). Voice only while moving: the screen shows one big number, nothing to read or tap.
 *
 * - The phone detects its own hard stop (GPS speed) and crash (accelerometer) and reports it.
 * - Warnings from the vehicles ahead are spoken: voice pack clips from Polly when present
 *   (shared/voice, served at /hi/... and /en/...), the browser's own speech otherwise.
 */
import { useEffect, useRef, useState } from "react";
import { MOCK_WS_URL, type ClientMsg, type Lang, type ServerMsg, type WarningMsg } from "@kohra/shared";
import { CrashDetector, HardStopDetector } from "@kohra/shared/detect";

const WS_URL: string = import.meta.env.VITE_WS_URL || MOCK_WS_URL;

function vehicleId(): string {
  let id = localStorage.getItem("kohra.vehicleId");
  if (!id) localStorage.setItem("kohra.vehicleId", (id = `phone-${crypto.randomUUID().slice(0, 8)}`));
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

/** Play a voice-pack clip; fall back to speech with `fallback` text. */
function say(key: string, lang: Lang, fallback: string) {
  const entry = manifest?.[lang]?.[key];
  if (entry) {
    audio.src = `/${entry.file}`;
    audio.play().catch(() => speakText(fallback, lang));
  } else speakText(fallback, lang);
}

function phrase(w: WarningMsg, lang: Lang): string {
  const what = { stopped_vehicle: ["Vehicle stopped", "गाड़ी रुकी है"], crash: ["Crash", "दुर्घटना"], fog_wall: ["Thick fog", "घना कोहरा"] }[w.hazard];
  const slow = w.suggestedKmh ? (lang === "hi" ? ` ${w.suggestedKmh} की रफ़्तार से चलें।` : ` Slow to ${w.suggestedKmh}.`) : "";
  return lang === "hi" ? `${what[1]}, ${w.distanceM} मीटर आगे।${slow}` : `${what[0]}, ${w.distanceM} metres ahead.${slow}`;
}

/* ---------------- app ---------------- */

export function App() {
  const [started, setStarted] = useState(false);
  const [status, setStatus] = useState("not connected");
  const [speed, setSpeed] = useState(0);
  const [warning, setWarning] = useState<WarningMsg>();
  const [crashId, setCrashId] = useState<string>();
  const [lang, setLang] = useState<Lang>("hi");
  const [note, setNote] = useState("");
  const ws = useRef<WebSocket | undefined>(undefined);
  const last = useRef<GeolocationPosition | undefined>(undefined);
  const id = useRef(vehicleId());

  const send = (m: ClientMsg) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(m));

  async function start() {
    // iOS: motion sensors and audio need a tap first.
    const DME = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
    await DME.requestPermission?.().catch(() => undefined);
    audio.src = "data:audio/mp3;base64,"; // unlock the audio element inside the tap
    audio.play().catch(() => undefined);
    say("fog_mode_on", lang, lang === "hi" ? "कोहरा कवच चालू" : "Kohra Kavach is on");
    setStarted(true);
  }

  // Keep the screen on while driving.
  useEffect(() => {
    if (!started) return;
    let lock: WakeLockSentinel | undefined;
    const take = () => navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => undefined);
    take();
    const onVis = () => document.visibilityState === "visible" && take();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      lock?.release();
    };
  }, [started]);

  // Connection, GPS, hard-stop and crash detection.
  useEffect(() => {
    if (!started) return;
    const hardStop = new HardStopDetector();
    const crash = new CrashDetector();
    let warningTimer: ReturnType<typeof setTimeout> | undefined;

    const sock = new WebSocket(WS_URL);
    ws.current = sock;
    sock.onopen = () => {
      setStatus("connected");
      send({ action: "join", role: "vehicle", vehicleId: id.current, kind: "car", lang });
    };
    sock.onclose = () => setStatus("disconnected");
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.type === "warning") {
        send({ action: "ack", vehicleId: id.current, warningId: m.warningId, receivedTs: Date.now() });
        setWarning(m);
        say(m.voiceKey, lang, phrase(m, lang));
        clearTimeout(warningTimer);
        warningTimer = setTimeout(() => setWarning(undefined), 20_000);
      } else if (m.type === "crash_check") {
        setCrashId(m.crashId);
        say("are_you_ok", lang, lang === "hi" ? "क्या आप ठीक हैं? ठीक हैं तो बटन दबाएँ।" : "Are you OK? Tap the button if you are.");
      }
    };

    const watch = navigator.geolocation.watchPosition(
      (p) => {
        last.current = p;
        const kmh = Math.max(0, (p.coords.speed ?? 0) * 3.6);
        setSpeed(kmh);
        send({ action: "pos", vehicleId: id.current, ts: p.timestamp, lat: p.coords.latitude, lon: p.coords.longitude, speedKmh: kmh, heading: p.coords.heading ?? undefined });
        const ev = hardStop.push(p.timestamp, kmh);
        if (ev) {
          send({ action: "hardstop", vehicleId: id.current, ts: ev.ts, lat: p.coords.latitude, lon: p.coords.longitude, speedBeforeKmh: ev.speedBeforeKmh, peakDecelMs2: ev.peakDecelMs2 });
          setNote("Your stop was shared with the traffic behind you. Hazard lights on.");
        }
      },
      (err) => setStatus(`GPS: ${err.message}`),
      { enableHighAccuracy: true, maximumAge: 0 },
    );

    const onMotion = (e: DeviceMotionEvent) => {
      const a = e.acceleration;
      if (!a || a.x === null || a.y === null || a.z === null) return;
      const ev = crash.push(Date.now(), Math.hypot(a.x, a.y, a.z));
      const p = last.current;
      if (ev && p) send({ action: "crash", vehicleId: id.current, ts: ev.ts, lat: p.coords.latitude, lon: p.coords.longitude, peakG: ev.peakG });
    };
    window.addEventListener("devicemotion", onMotion);

    return () => {
      navigator.geolocation.clearWatch(watch);
      window.removeEventListener("devicemotion", onMotion);
      clearTimeout(warningTimer);
      sock.close();
    };
  }, [started, lang]);

  if (!started)
    return (
      <main style={styles.main}>
        <h1 style={{ fontSize: 40, margin: 0 }}>Kohra Kavach</h1>
        <p style={{ fontSize: 20, maxWidth: 360 }}>Spoken warnings from the vehicles ahead of you in fog. Keep your eyes on the road.</p>
        <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} style={styles.select}>
          <option value="hi">हिन्दी</option>
          <option value="en">English</option>
        </select>
        <button style={styles.big} onClick={start}>
          Start drive
        </button>
      </main>
    );

  return (
    <main style={{ ...styles.main, background: crashId ? "#5a3a00" : warning ? "#7a1010" : "#111" }}>
      <div style={{ opacity: 0.6, fontSize: 14 }}>
        {status} · {speed.toFixed(0)} km/h
      </div>
      {warning ? (
        <>
          <div style={{ fontSize: 112, fontWeight: 800, lineHeight: 1 }}>{warning.distanceM} m</div>
          <div style={{ fontSize: 30 }}>{{ stopped_vehicle: "Vehicle stopped ahead", crash: "Crash ahead", fog_wall: "Thick fog ahead" }[warning.hazard]}</div>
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
      {note && <div style={{ fontSize: 16, opacity: 0.8, maxWidth: 360 }}>{note}</div>}
      <div style={{ fontSize: 13, opacity: 0.5, maxWidth: 360 }}>No warning does not mean the road is clear. Slow down, keep your distance, low beam.</div>
      {import.meta.env.DEV && (
        <button
          style={styles.small}
          onClick={() => {
            const p = last.current;
            if (p) send({ action: "hardstop", vehicleId: id.current, ts: Date.now(), lat: p.coords.latitude, lon: p.coords.longitude, speedBeforeKmh: 80, peakDecelMs2: 7 });
          }}
        >
          dev: send hard stop
        </button>
      )}
    </main>
  );
}

const styles = {
  main: { minHeight: "100vh", margin: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 20, color: "#fff", background: "#111", fontFamily: "system-ui, sans-serif", textAlign: "center", padding: 24, boxSizing: "border-box" },
  big: { fontSize: 32, padding: "24px 48px", borderRadius: 16, border: 0, background: "#f2c200", color: "#111", fontWeight: 700 },
  small: { fontSize: 12, padding: 8, background: "transparent", color: "#888", border: "1px solid #444", borderRadius: 8 },
  select: { fontSize: 20, padding: 8 },
} satisfies Record<string, React.CSSProperties>;
