/** One carriageway (towards Agra) drawn as a straight strip, placed by chainage. */
import type { FogBank, SimVehicle } from "@kohra/shared/traffic";

const W = 1000;
const H = 74;
const ROAD_Y = 22;
const ROAD_H = 30;
const KIND_COLOR: Record<string, string> = { car: "#8ec5ff", truck: "#c3a6ff", bus: "#5ed3c7", bike: "#e6edf2" };

interface Props {
  label: string;
  tone: "off" | "on";
  vehicles: SimVehicle[];
  window: [number, number];
  visibilityM: number;
  fogBank?: FogBank;
  /** vehicle id -> sim time of its last warning */
  warnedAt?: Map<string, number>;
  t: number;
  stats: string;
}

export function Road({ label, tone, vehicles, window: [from, to], visibilityM, fogBank, warnedAt, t, stats }: Props) {
  const x = (m: number) => ((m - from) / (to - from)) * W;
  const fogOpacity = Math.max(0.05, Math.min(0.45, 18 / visibilityM));
  const ticks: number[] = [];
  for (let m = Math.ceil(from / 100) * 100; m <= to; m += 100) ticks.push(m);
  const lane = vehicles.filter((v) => v.dir === 1 && v.chainageM >= from - 20 && v.chainageM <= to + 20);
  const crashedN = vehicles.filter((v) => v.dir === 1 && v.crashed).length;

  return (
    <section style={{ marginTop: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 20, color: tone === "on" ? "#4cc38a" : "#e6edf2" }}>{label}</h2>
        <span style={{ fontSize: 18, color: crashedN ? "#f0524f" : "#9fb0bf" }}>{stats}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block" }} role="img" aria-label={`${label}: ${stats}`}>
        <rect x={0} y={ROAD_Y} width={W} height={ROAD_H} fill="#1d2833" rx={4} />
        <line x1={0} x2={W} y1={ROAD_Y + ROAD_H / 2} y2={ROAD_Y + ROAD_H / 2} stroke="#3a4b5a" strokeDasharray="10 12" />
        <rect x={0} y={ROAD_Y - 4} width={W} height={ROAD_H + 8} fill="#dfe7ec" opacity={fogOpacity} />
        {fogBank && fogBank.toM > from && fogBank.fromM < to && (
          <g>
            <rect x={x(Math.max(from, fogBank.fromM))} y={ROAD_Y - 8} width={x(Math.min(to, fogBank.toM)) - x(Math.max(from, fogBank.fromM))} height={ROAD_H + 16} fill="#dfe7ec" opacity={0.62} />
            <text x={x(fogBank.fromM) + 6} y={12} fill="#dfe7ec" fontSize={12}>
              fog wall: {fogBank.visibilityM} m visibility
            </text>
          </g>
        )}
        {ticks.map((m) => (
          <g key={m}>
            <line x1={x(m)} x2={x(m)} y1={ROAD_Y + ROAD_H + 2} y2={ROAD_Y + ROAD_H + (m % 500 === 0 ? 9 : 5)} stroke="#5b6b78" />
            {m % 500 === 0 && (
              <text x={x(m)} y={H - 2} fill="#9fb0bf" fontSize={11} textAnchor="middle">
                km {(m / 1000).toFixed(1)}
              </text>
            )}
          </g>
        ))}
        {lane.map((v) => {
          const cx = x(v.chainageM);
          const big = v.kind === "truck" || v.kind === "bus";
          const w = big ? 18 : 13;
          const h = big ? 10 : 8;
          const cy = ROAD_Y + ROAD_H / 2;
          const heard = warnedAt?.get(v.vehicleId);
          const recent = heard !== undefined && t - heard < 2.5;
          const advised = v.slowToKmh !== undefined || v.warnedHazardChainageM !== undefined;
          return (
            <g key={v.vehicleId}>
              <title>{`${v.vehicleId} (${v.kind}) ${Math.round(v.speedKmh)} km/h${v.crashed ? ", crashed" : ""}`}</title>
              {(advised || recent) && !v.crashed && <rect x={cx - w - 3} y={cy - h / 2 - 3} width={w + 6} height={h + 6} rx={3} fill="none" stroke="#f5a524" strokeWidth={recent ? 2.5 : 1.2} />}
              <rect x={cx - w} y={cy - h / 2} width={w} height={h} rx={2} fill={v.crashed ? "#f0524f" : KIND_COLOR[v.kind] ?? "#e6edf2"} />
              {v.crashed && <text x={cx - w / 2} y={cy - 8} fill="#f0524f" fontSize={13} textAnchor="middle" fontWeight={700}>✕</text>}
              {recent && !v.crashed && <text x={cx - w / 2} y={cy - 9} fill="#f5a524" fontSize={12} textAnchor="middle">🔊</text>}
            </g>
          );
        })}
      </svg>
    </section>
  );
}
