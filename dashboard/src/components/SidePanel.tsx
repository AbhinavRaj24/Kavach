/** Right-hand panel: what's happening now, warning delivery times, filters and the live event feed. */
import type { FeedItem, State } from "../store";
import type { VehiclePos } from "../types";
import { KIND_COLOR, KIND_LABEL } from "./colors";

export type VehicleFilter = "all" | "fleet" | "phones";

interface Props {
  state: State;
  allVehicles: VehiclePos[];
  filter: VehicleFilter;
  onFilter(f: VehicleFilter): void;
  onFocus(target: NonNullable<FeedItem["focus"]>): void;
  mock: boolean;
}

const FILTERS: { id: VehicleFilter; label: string; hint: string }[] = [
  { id: "all", label: "All vehicles", hint: "Every vehicle on the corridor" },
  { id: "fleet", label: "Fleet", hint: "Trucks and buses only" },
  { id: "phones", label: "Phones", hint: "Real phones only, no simulated vehicles" },
];

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export function SidePanel({ state, allVehicles, filter, onFilter, onFocus, mock }: Props) {
  const phones = allVehicles.filter((v) => !v.sim).length;
  const walls = Object.values(state.walls).length;
  const openCrashes = Object.values(state.crashes).filter((c) => c.status !== "driver_ok").length;
  const last = state.deliveries[0];
  const maxBar = Math.max(1000, ...state.deliveries.map((d) => d.maxLatencyMs));

  return (
    <aside className="panel" aria-label="Operations panel">
      <section className="now" aria-label="Right now">
        <div className="now-cell">
          <span className="now-num">{allVehicles.length}</span>
          <span className="now-label">vehicles on the road{phones ? `, ${phones} on real phones` : ""}</span>
        </div>
        <div className={`now-cell ${walls ? "is-warn" : ""}`}>
          <span className="now-num">{walls}</span>
          <span className="now-label">{walls === 1 ? "fog wall" : "fog walls"} active</span>
        </div>
        <div className={`now-cell ${openCrashes ? "is-alert" : ""}`}>
          <span className="now-num">{openCrashes}</span>
          <span className="now-label">{openCrashes === 1 ? "crash" : "crashes"} needing attention</span>
        </div>
      </section>

      <section className="delivery" aria-label="Warning delivery time">
        <h2>Warning delivery</h2>
        {last ? (
          <>
            <p className="delivery-head">
              <span className="delivery-big">{Math.round(last.p50LatencyMs)}</span>
              <span className="delivery-unit">ms typical</span>
              <span className="delivery-max">slowest {Math.round(last.maxLatencyMs)} ms, {last.recipients} warned</span>
            </p>
            <ol className="bars" aria-label="Recent warnings, newest first">
              {state.deliveries.map((d) => (
                <li key={`${d.hazardId}-${d.at}`} title={`${d.recipients} warned: typical ${d.p50LatencyMs} ms, slowest ${d.maxLatencyMs} ms`}>
                  <span className="bar-max" style={{ height: `${(d.maxLatencyMs / maxBar) * 100}%` }} />
                  <span className="bar-p50" style={{ height: `${(d.p50LatencyMs / maxBar) * 100}%` }} />
                </li>
              ))}
            </ol>
            <p className="fine">Time from a vehicle stopping to the warning playing on phones behind it. Goal: under 1,000 ms.</p>
          </>
        ) : (
          <p className="empty">No warnings sent yet. When a vehicle stops, delivery times appear here.</p>
        )}
      </section>

      <section className="filters" aria-label="Show on map">
        <h2>Show on map</h2>
        <div className="seg" role="radiogroup" aria-label="Vehicle filter">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="radio"
              aria-checked={filter === f.id}
              className={filter === f.id ? "seg-on" : ""}
              title={f.hint}
              onClick={() => onFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <ul className="legend">
          {(Object.keys(KIND_COLOR) as (keyof typeof KIND_COLOR)[]).map((k) => (
            <li key={k}><span className="swatch" style={{ background: KIND_COLOR[k] }} />{KIND_LABEL[k]}</li>
          ))}
          <li><span className="swatch swatch-real" />Real phone</li>
          <li><span className="swatch swatch-fog" />Fog forecast</li>
          <li><span className="swatch swatch-wall" />Fog wall</li>
        </ul>
      </section>

      <section className="feed" aria-label="Live events">
        <h2>Live events</h2>
        {state.feed.length === 0 ? (
          <p className="empty">
            {mock
              ? "Waiting for the demo scenario. The first fog forecast arrives in a few seconds."
              : "Waiting for events from the highway. They appear here as they happen."}
          </p>
        ) : (
          <ol className="feed-list" aria-live="polite">
            {state.feed.map((f) => (
              <li key={f.id} className={`feed-item sev-${f.severity}`}>
                <button disabled={!f.focus} onClick={() => f.focus && onFocus(f.focus)}>
                  <time dateTime={new Date(f.at).toISOString()}>{time(f.at)}</time>
                  <span>{f.text}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </aside>
  );
}
