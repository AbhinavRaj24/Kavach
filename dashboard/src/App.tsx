/**
 * Patrol and fleet dashboard (Part B, Abhinav Kumar).
 * This starter connects, joins as a dashboard and lists what arrives.
 * TODO(B): Amazon Location Service map (MapLibre), vehicles by kind, hazards, fog walls,
 *          fog-risk layer, crash alerts, delivery-time panel, Cognito sign-in.
 */
import { useEffect, useState } from "react";
import { MOCK_WS_URL, type KohraEvent, type ServerMsg, type VehicleState } from "@kohra/shared";

const WS_URL: string = import.meta.env.VITE_WS_URL || MOCK_WS_URL;

export function App() {
  const [status, setStatus] = useState("connecting");
  const [vehicles, setVehicles] = useState<Record<string, VehicleState>>({});
  const [events, setEvents] = useState<KohraEvent[]>([]);

  useEffect(() => {
    const ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      setStatus("connected");
      ws.send(JSON.stringify({ action: "join", role: "dashboard" }));
    };
    ws.onclose = () => setStatus("disconnected");
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.type === "positions") setVehicles((prev) => ({ ...prev, ...Object.fromEntries(m.vehicles.map((v) => [v.vehicleId, v])) }));
      if (m.type === "event") setEvents((prev) => [m.event, ...prev].slice(0, 50));
    };
    return () => ws.close();
  }, []);

  const list = Object.values(vehicles);
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 24 }}>
      <h1>Kohra Kavach: patrol and fleet view</h1>
      <p>
        {WS_URL} · {status} · {list.length} vehicles · {list.filter((v) => v.speedKmh < 5).length} stopped
      </p>
      <h2>Events</h2>
      <ul>
        {events.map((ev, i) => (
          <li key={i}>
            <b>{ev.type}</b> <code>{JSON.stringify(ev.detail)}</code>
          </li>
        ))}
      </ul>
    </main>
  );
}
