/**
 * Highway simulator (Part A): virtual vehicles on the Yamuna Expressway.
 *
 * App ON:  every vehicle runs Kohra Kavach. Positions go to the core, each vehicle runs the
 *          same hard-stop detector as a phone, and warned vehicles slow down early.
 * App OFF: the same traffic with nobody connected. Drivers see only as far as the fog allows,
 *          which is what produces the pileup for the side-by-side video.
 *
 * TODO(A): map view, scripted demo run, side-by-side mode.
 */
import { useEffect, useRef, useState } from "react";
import { MOCK_WS_URL, type ClientMsg, type ServerMsg, type WarningMsg } from "@kohra/shared";
import { corridor, fromChainage } from "@kohra/shared/corridor";
import { makeVehicles, step, toFixes, type SimVehicle } from "@kohra/shared/traffic";
import { StopDetector } from "@kohra/shared/detect";

const WS_URL: string = import.meta.env.VITE_WS_URL || MOCK_WS_URL;
const START_M = 63000;

function freshTraffic(): SimVehicle[] {
  return [...makeVehicles({ count: 12, dir: 1, startChainageM: START_M, spacingM: 60 }), ...makeVehicles({ count: 6, dir: -1, startChainageM: START_M - 2000, spacingM: 150, seed: 3 })];
}

export function App() {
  const [appOn, setAppOn] = useState(true);
  const [running, setRunning] = useState(false);
  const [visibilityM, setVisibilityM] = useState(50);
  const [status, setStatus] = useState("idle");
  const [, force] = useState(0);
  const vehicles = useRef<SimVehicle[]>(freshTraffic());
  const detectors = useRef(new Map<string, StopDetector>());
  const lastWarning = useRef(new Map<string, WarningMsg>());
  const ws = useRef<WebSocket | undefined>(undefined);

  const send = (m: ClientMsg) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(m));

  function reset() {
    vehicles.current = freshTraffic();
    detectors.current.clear();
    lastWarning.current.clear();
    force((n) => n + 1);
  }

  // Connection: only when the app is on.
  useEffect(() => {
    if (!running || !appOn) return;
    const sock = new WebSocket(WS_URL);
    ws.current = sock;
    sock.onopen = () => {
      setStatus("connected");
      send({ action: "join", role: "simulator" });
    };
    sock.onclose = () => setStatus("disconnected");
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.type !== "warning") return;
      const v = vehicles.current.find((x) => x.vehicleId === m.vehicleId);
      if (!v) return;
      // A driver reacts to the nearest hazard they have been told about.
      const at = v.chainageM + v.dir * m.distanceM;
      if (v.warnedHazardChainageM === undefined || (at - v.warnedHazardChainageM) * v.dir < 0) {
        v.warnedHazardChainageM = at;
        v.warnedForS = 0;
      }
      lastWarning.current.set(m.vehicleId, m);
      send({ action: "ack", vehicleId: m.vehicleId, warningId: m.warningId, receivedTs: Date.now() });
    };
    return () => {
      sock.close();
      ws.current = undefined;
      setStatus("idle");
    };
  }, [running, appOn]);

  // Physics and reporting at 1 Hz (positions), physics at 10 Hz.
  useEffect(() => {
    if (!running) return;
    let tick = 0;
    const timer = setInterval(() => {
      const crashed = step(vehicles.current, 0.1, { visibilityM, reactionS: 1.2 });
      tick++;
      const now = Date.now();
      if (appOn) {
        for (const id of crashed) {
          const v = vehicles.current.find((x) => x.vehicleId === id)!;
          const p = fromChainage(v.chainageM);
          send({ action: "crash", vehicleId: id, ts: now, lat: p.lat, lon: p.lon, peakG: 6 });
        }
      }
      if (tick % 10 === 0) {
        if (appOn) {
          for (const v of vehicles.current) {
            let d = detectors.current.get(v.vehicleId);
            if (!d) detectors.current.set(v.vehicleId, (d = new StopDetector()));
            // Same 1 Hz speed samples a phone's GPS would give.
            const { braking, stop } = d.push(now, v.speedKmh);
            const p = fromChainage(v.chainageM);
            if (braking) send({ action: "braking", vehicleId: v.vehicleId, ts: braking.ts, lat: p.lat, lon: p.lon, speedBeforeKmh: braking.speedBeforeKmh, speedNowKmh: braking.speedNowKmh, decelMs2: braking.decelMs2 });
            if (stop) send({ action: "hardstop", vehicleId: v.vehicleId, ts: stop.ts, lat: p.lat, lon: p.lon, speedBeforeKmh: stop.speedBeforeKmh, peakDecelMs2: stop.peakDecelMs2 });
          }
          send({ action: "pos_batch", items: toFixes(vehicles.current, now) });
        }
        force((n) => n + 1);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [running, appOn, visibilityM]);

  const lead = vehicles.current[0]!;
  const crashes = vehicles.current.filter((v) => v.crashed).length;

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 24, maxWidth: 900 }}>
      <h1>Highway simulator</h1>
      <p>
        {corridor.name}, {(corridor.lengthM / 1000).toFixed(1)} km · {appOn ? `${WS_URL} · ${status}` : "app OFF: nothing is sent"}
      </p>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button onClick={() => setRunning((r) => !r)}>{running ? "Pause" : "Start"}</button>
        <button onClick={() => (lead.stopping = true)} disabled={lead.stopping}>
          Stop lead vehicle
        </button>
        <button onClick={reset}>Reset</button>
        <label>
          <input type="checkbox" checked={appOn} onChange={(e) => setAppOn(e.target.checked)} /> Kohra Kavach on
        </label>
        <label>
          Visibility {visibilityM} m <input type="range" min={20} max={300} step={10} value={visibilityM} onChange={(e) => setVisibilityM(Number(e.target.value))} />
        </label>
      </div>
      <h2 style={{ color: crashes ? "#b00" : "#070" }}>{crashes ? `${crashes} vehicles crashed` : "No crashes"}</h2>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead>
          <tr>
            <th align="left">vehicle</th>
            <th align="right">km</th>
            <th align="right">gap to lead (m)</th>
            <th align="right">km/h</th>
            <th align="left">last warning</th>
            <th align="left">state</th>
          </tr>
        </thead>
        <tbody>
          {vehicles.current.map((v) => {
            const w = lastWarning.current.get(v.vehicleId);
            return (
              <tr key={v.vehicleId} style={{ background: v.crashed ? "#fdd" : v.stopping ? "#ffd" : undefined }}>
                <td>
                  {v.vehicleId} ({v.kind}, {v.dir === 1 ? "→ Agra" : "→ Noida"})
                </td>
                <td align="right">{(v.chainageM / 1000).toFixed(2)}</td>
                <td align="right">{v.dir === lead.dir ? Math.round((lead.chainageM - v.chainageM) * v.dir) : ""}</td>
                <td align="right">{v.speedKmh.toFixed(0)}</td>
                <td>{w ? `${w.voiceKey} (${w.distanceM} m)${w.level === "strong" ? " STRONG" : ""}` : ""}</td>
                <td>{v.crashed ? "CRASHED" : v.stopping ? "stopping" : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </main>
  );
}
