/**
 * The whole expressway as one straight strip, both carriageways, like a
 * signal-box track diagram. Everything is placed by chainage, so it works
 * even before the map has loaded.
 */
import { km, towards } from "../corridor";
import type { State } from "../store";
import type { VehiclePos } from "../types";
import { KIND_COLOR } from "./colors";

interface Props {
  lengthM: number;
  state: State;
  vehicles: VehiclePos[];
  tollPlazasKm: number[];
  onFocus(target: { lon: number; lat: number } | { chainageM: number }): void;
}

const W = 1000;
const LEFT = 132;
const RIGHT = 948;
const LANE = { 1: { y: 26, h: 26, label: "To Agra" }, [-1]: { y: 74, h: 26, label: "To Greater Noida" } } as const;
const AXIS_Y = 118;

export function RoadStrip({ lengthM, state, vehicles, tollPlazasKm, onFocus }: Props) {
  const L = Math.max(lengthM, 1);
  const x = (m: number) => LEFT + (Math.max(0, Math.min(L, m)) / L) * (RIGHT - LEFT);
  const lane = (dir: number) => LANE[dir === -1 ? -1 : 1];
  const ticks: number[] = [];
  for (let k = 0; k <= L / 1000; k += 10) ticks.push(k);

  const activate = (fn: () => void) => ({
    role: "button",
    tabIndex: 0,
    onClick: fn,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); }
    },
  });

  return (
    <svg className="strip" viewBox={`0 0 ${W} 144`} role="img" aria-label="Both carriageways of the expressway, from Greater Noida to Agra">
      {/* Lanes */}
      {([1, -1] as const).map((d) => (
        <g key={d}>
          <text className="strip-lane" x={LEFT - 12} y={lane(d).y + lane(d).h / 2 + 5} textAnchor="end">{lane(d).label}</text>
          <rect className="strip-road" x={LEFT} y={lane(d).y} width={RIGHT - LEFT} height={lane(d).h} rx={3} />
          <line className="strip-centre" x1={LEFT} x2={RIGHT} y1={lane(d).y + lane(d).h / 2} y2={lane(d).y + lane(d).h / 2} />
        </g>
      ))}

      {/* Fog forecast */}
      {(state.fogRisk?.segments ?? []).filter((s) => s.risk !== "low").map((s, i) => (
        <rect
          key={`fr${i}`}
          className={`strip-fog strip-fog-${s.risk}`}
          x={x(Math.min(s.fromM, s.toM))}
          width={Math.max(2, x(Math.max(s.fromM, s.toM)) - x(Math.min(s.fromM, s.toM)))}
          y={lane(s.dir).y}
          height={lane(s.dir).h}
        >
          <title>{`${s.risk === "very_dense" ? "Very dense" : "Dense"} fog forecast, ${km(s.fromM)} to ${km(s.toM)}, visibility about ${s.visibilityM} m`}</title>
        </rect>
      ))}

      {/* Toll plazas */}
      {tollPlazasKm.filter((k) => k * 1000 <= L).map((k) => (
        <g key={`toll${k}`}>
          <line className="strip-toll" x1={x(k * 1000)} x2={x(k * 1000)} y1={18} y2={108} />
          <text className="strip-small" x={x(k * 1000)} y={13} textAnchor="middle">Toll</text>
        </g>
      ))}

      {/* Fog walls */}
      {Object.values(state.walls).map((w) => {
        const l = lane(w.dir);
        const x1 = x(w.chainageStartM), x2 = x(w.chainageEndM);
        const width = Math.max(10, x2 - x1);
        const labelY = w.dir === 1 ? l.y - 6 : l.y + l.h + 14;
        return (
          <g key={w.wallId} className="strip-hit" {...activate(() => onFocus({ chainageM: (w.chainageStartM + w.chainageEndM) / 2 }))}>
            <title>{`Fog wall ${km(w.chainageStartM)} to ${km(w.chainageEndM)} ${towards(w.dir)}: ${w.vehicleCount} vehicles slowed. Advice ${w.suggestedKmh} km/h.`}</title>
            <rect className="strip-wall" x={x1 - (width - (x2 - x1)) / 2} y={l.y - 2} width={width} height={l.h + 4} rx={2} />
            <text className="strip-wall-label" x={x1 + (x2 - x1) / 2} y={labelY} textAnchor="middle">{`Slow to ${w.suggestedKmh}`}</text>
          </g>
        );
      })}

      {/* Vehicles */}
      {vehicles.map((v) => {
        const l = lane(v.dir);
        const cy = l.y + l.h / 2 + (v.sim ? (hash(v.vehicleId) % 3 - 1) * 6 : 0);
        const cx = x(v.chainageM);
        const s = v.sim ? 4.2 : 6;
        const pts = v.dir === 1
          ? `${cx + s},${cy} ${cx - s},${cy - s * 0.8} ${cx - s},${cy + s * 0.8}`
          : `${cx - s},${cy} ${cx + s},${cy - s * 0.8} ${cx + s},${cy + s * 0.8}`;
        return (
          <polygon key={v.vehicleId} className={v.sim ? "strip-veh" : "strip-veh strip-veh-real"} points={pts} fill={KIND_COLOR[v.kind] ?? "#e6edf2"}>
            <title>{`${v.sim ? "Simulated" : "Phone"} ${v.kind}, ${Math.round(v.speedKmh)} km/h at ${km(v.chainageM)}`}</title>
          </polygon>
        );
      })}

      {/* Stopped vehicles */}
      {Object.values(state.stopped).map((h) => {
        const l = lane(h.dir);
        return (
          <g key={h.hazardId} className="strip-hit" {...activate(() => onFocus({ lon: h.lon, lat: h.lat }))}>
            <title>{`Vehicle stopped at ${km(h.chainageM)} ${towards(h.dir)}`}</title>
            <rect className="strip-stop" x={x(h.chainageM) - 6} y={l.y + l.h / 2 - 6} width={12} height={12} rx={1.5} />
          </g>
        );
      })}

      {/* Braking ahead (stage 1, short-lived) */}
      {Object.values(state.braking).map((b) => {
        const l = lane(b.dir);
        const cx = x(b.chainageM), cy = l.y + l.h / 2;
        return (
          <g key={b.hazardId} className="strip-hit" {...activate(() => onFocus({ lon: b.lon, lat: b.lat }))}>
            <title>{`${b.level === "strong" ? "Hard braking (strong)" : "Hard braking"} at ${km(b.chainageM)} ${towards(b.dir)}`}</title>
            <polygon className={b.level === "strong" ? "strip-brake strip-brake-strong" : "strip-brake"} points={`${cx},${cy - 7} ${cx + 7},${cy} ${cx},${cy + 7} ${cx - 7},${cy}`} />
          </g>
        );
      })}

      {/* Crashes */}
      {Object.values(state.crashes).filter((c) => Number.isFinite(c.chainageM)).map((c) => {
        const l = lane(c.dir);
        const cx = x(c.chainageM), cy = l.y + l.h / 2;
        return (
          <g key={c.crashId} className={`strip-hit strip-crash strip-crash-${c.status}`} {...activate(() => onFocus({ lon: c.lon, lat: c.lat }))}>
            <title>{c.status === "asking" ? `Possible crash at ${km(c.chainageM)}: asking the driver` : c.status === "driver_ok" ? `Driver at ${km(c.chainageM)} is OK` : `Crash at ${km(c.chainageM)}: help notified`}</title>
            <circle className="strip-crash-ring" cx={cx} cy={cy} r={11} />
            <circle className="strip-crash-dot" cx={cx} cy={cy} r={5.5} />
          </g>
        );
      })}

      {/* Kilometre axis */}
      <line className="strip-axis" x1={LEFT} x2={RIGHT} y1={AXIS_Y} y2={AXIS_Y} />
      {ticks.map((k) => (
        <g key={`t${k}`}>
          <line className="strip-axis" x1={x(k * 1000)} x2={x(k * 1000)} y1={AXIS_Y} y2={AXIS_Y + (k % 50 === 0 ? 7 : 4)} />
          {k % 20 === 0 && <text className="strip-small" x={x(k * 1000)} y={AXIS_Y + 19} textAnchor="middle">{k}</text>}
        </g>
      ))}
      <text className="strip-place" x={LEFT - 12} y={AXIS_Y + 19} textAnchor="end">Greater Noida</text>
      <text className="strip-place" x={RIGHT + 12} y={AXIS_Y + 19}>Agra</text>
      <text className="strip-small" x={RIGHT + 12} y={AXIS_Y + 4}>km</text>
    </svg>
  );
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
