/**
 * Highway simulator (Part A): virtual vehicles on the Yamuna Expressway, sent to the core as pos_batch.
 * TODO(A): map view, "no app" mode for the side-by-side pileup, react to warnings (warnedHazardChainageM),
 *          send hardstop/crash for the stopped vehicle, fog visibility slider.
 */
import { useEffect, useRef, useState } from "react";
import { MOCK_WS_URL, type ClientMsg, type ServerMsg } from "@kohra/shared";
import { corridor } from "@kohra/shared/corridor";
import { makeVehicles, step, toFixes, type SimVehicle } from "@kohra/shared/traffic";

const WS_URL: string = import.meta.env.VITE_WS_URL || MOCK_WS_URL;

export function App() {
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("idle");
  const [, force] = useState(0);
  const vehicles = useRef<SimVehicle[]>(makeVehicles({ count: 12, dir: 1, startChainageM: 63000, spacingM: 220 }));
  const ws = useRef<WebSocket | undefined>(undefined);

  const send = (m: ClientMsg) => ws.current?.readyState === WebSocket.OPEN && ws.current.send(JSON.stringify(m));

  useEffect(() => {
    if (!running) return;
    const sock = new WebSocket(WS_URL);
    ws.current = sock;
    sock.onopen = () => {
      setStatus("connected");
      send({ action: "join", role: "simulator" });
    };
    sock.onclose = () => setStatus("disconnected");
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.type === "warning") console.log("warning for", m.vehicleId, m.distanceM);
    };
    const tick = setInterval(() => {
      step(vehicles.current, 1, { visibilityM: 60, reactionS: 1.2 });
      send({ action: "pos_batch", items: toFixes(vehicles.current) });
      force((n) => n + 1);
    }, 1000);
    return () => {
      clearInterval(tick);
      sock.close();
    };
  }, [running]);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 24 }}>
      <h1>Highway simulator</h1>
      <p>
        {corridor.name}, {(corridor.lengthM / 1000).toFixed(1)} km · {WS_URL} · {status}
      </p>
      <button onClick={() => setRunning((r) => !r)}>{running ? "Stop" : "Start"}</button>{" "}
      <button onClick={() => (vehicles.current[0]!.stopping = true)}>Stop lead vehicle</button>
      <table style={{ marginTop: 16, borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th align="left">vehicle</th>
            <th align="right">km</th>
            <th align="right">km/h</th>
            <th align="left">state</th>
          </tr>
        </thead>
        <tbody>
          {vehicles.current.map((v) => (
            <tr key={v.vehicleId}>
              <td>
                {v.vehicleId} ({v.kind})
              </td>
              <td align="right">{(v.chainageM / 1000).toFixed(2)}</td>
              <td align="right">{v.speedKmh.toFixed(0)}</td>
              <td>{v.crashed ? "CRASHED" : v.stopping ? "stopping" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
