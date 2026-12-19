/**
 * Driver app (Part A). Voice-only while moving: the screen shows one big number.
 * TODO(A): on-phone hard-stop and crash detection from GPS speed + DeviceMotion (RULES in @kohra/shared),
 *          voice pack playback (shared/voice) with speech fallback, wake lock, fog-mode banner.
 */
import { useEffect, useRef, useState } from "react";
import { MOCK_WS_URL, type ClientMsg, type ServerMsg, type WarningMsg } from "@kohra/shared";

const WS_URL: string = import.meta.env.VITE_WS_URL || MOCK_WS_URL;

function vehicleId(): string {
  let id = localStorage.getItem("kohra.vehicleId");
  if (!id) localStorage.setItem("kohra.vehicleId", (id = `phone-${crypto.randomUUID().slice(0, 8)}`));
  return id;
}

function speak(text: string, lang: "hi" | "en") {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === "hi" ? "hi-IN" : "en-IN";
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function phrase(w: WarningMsg, lang: "hi" | "en"): string {
  const what = { stopped_vehicle: ["Vehicle stopped", "गाड़ी रुकी है"], crash: ["Crash", "दुर्घटना"], fog_wall: ["Thick fog", "घना कोहरा"] }[w.hazard];
  return lang === "hi" ? `${what[1]}, ${w.distanceM} मीटर आगे। धीरे चलें।` : `${what[0]}, ${w.distanceM} metres ahead. Slow down.`;
}

export function App() {
  const [started, setStarted] = useState(false);
  const [status, setStatus] = useState("not connected");
  const [warning, setWarning] = useState<WarningMsg>();
  const [crashId, setCrashId] = useState<string>();
  const [lang, setLang] = useState<"hi" | "en">("hi");
  const ws = useRef<WebSocket | undefined>(undefined);
  const last = useRef<GeolocationPosition | undefined>(undefined);
  const id = useRef(vehicleId());

  const send = (m: ClientMsg) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(m));

  async function start() {
    // iOS needs a tap before motion sensors and audio.
    const DME = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
    await DME.requestPermission?.().catch(() => undefined);
    speak(lang === "hi" ? "कोहरा कवच चालू" : "Kohra Kavach on", lang);
    setStarted(true);
  }

  useEffect(() => {
    if (!started) return;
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
        setWarning(m);
        speak(phrase(m, lang), lang);
        send({ action: "ack", vehicleId: id.current, warningId: m.warningId, receivedTs: Date.now() });
      } else if (m.type === "crash_check") {
        setCrashId(m.crashId);
        speak(lang === "hi" ? "क्या आप ठीक हैं?" : "Are you OK?", lang);
      }
    };
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        last.current = p;
        send({
          action: "pos",
          vehicleId: id.current,
          ts: p.timestamp,
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          speedKmh: (p.coords.speed ?? 0) * 3.6,
          heading: p.coords.heading ?? undefined,
        });
      },
      (err) => setStatus(`GPS: ${err.message}`),
      { enableHighAccuracy: true, maximumAge: 0 },
    );
    return () => {
      navigator.geolocation.clearWatch(watch);
      sock.close();
    };
  }, [started, lang]);

  if (!started)
    return (
      <main style={styles.main}>
        <h1>Kohra Kavach</h1>
        <p>Fog warnings from the vehicles ahead, spoken aloud.</p>
        <select value={lang} onChange={(e) => setLang(e.target.value as "hi" | "en")} style={styles.select}>
          <option value="hi">हिन्दी</option>
          <option value="en">English</option>
        </select>
        <button style={styles.big} onClick={start}>
          Start drive
        </button>
      </main>
    );

  return (
    <main style={{ ...styles.main, background: warning ? "#7a1010" : "#111" }}>
      <div style={{ opacity: 0.7 }}>{status}</div>
      {warning ? (
        <>
          <div style={{ fontSize: 96, fontWeight: 800 }}>{warning.distanceM} m</div>
          <div style={{ fontSize: 28 }}>{warning.hazard.replace("_", " ")} ahead</div>
        </>
      ) : (
        <div style={{ fontSize: 28 }}>Listening for the road ahead</div>
      )}
      {crashId && (
        <button
          style={{ ...styles.big, background: "#1d7a32" }}
          onClick={() => {
            send({ action: "crash_ok", vehicleId: id.current, crashId });
            setCrashId(undefined);
          }}
        >
          I'm OK
        </button>
      )}
      <button
        style={styles.small}
        onClick={() => {
          const p = last.current;
          if (p) send({ action: "hardstop", vehicleId: id.current, ts: Date.now(), lat: p.coords.latitude, lon: p.coords.longitude, speedBeforeKmh: 80, peakDecelMs2: 7 });
        }}
      >
        debug: send hard stop
      </button>
    </main>
  );
}

const styles = {
  main: { minHeight: "100vh", margin: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 24, color: "#fff", background: "#111", fontFamily: "system-ui, sans-serif", textAlign: "center", padding: 24 },
  big: { fontSize: 32, padding: "24px 48px", borderRadius: 16, border: 0, background: "#f2c200", color: "#111", fontWeight: 700 },
  small: { fontSize: 12, padding: 8, background: "transparent", color: "#888", border: "1px solid #444", borderRadius: 8 },
  select: { fontSize: 20, padding: 8 },
} satisfies Record<string, React.CSSProperties>;
