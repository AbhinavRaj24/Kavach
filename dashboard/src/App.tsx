import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Authenticator } from "@aws-amplify/ui-react";
import { authEnabled, config } from "./config";
import { loadCorridor, type Corridor } from "./corridor";
import { useKohraFeed, type LinkStatus } from "./feed";
import { initialState, reducer, type FeedItem } from "./store";
import { MapView, type MapHandle } from "./components/MapView";
import { RoadStrip } from "./components/RoadStrip";
import { SidePanel, type VehicleFilter } from "./components/SidePanel";

export default function App() {
  if (!authEnabled) return <Console />;
  return (
    <Authenticator hideSignUp components={{ Header: SignInHeader }}>
      {({ signOut, user }) => <Console userLabel={user?.signInDetails?.loginId ?? user?.username} onSignOut={signOut} />}
    </Authenticator>
  );
}

function SignInHeader() {
  return (
    <div className="signin-head">
      <Brand />
      <p>Sign in to the patrol and fleet dashboard. Accounts are created by the team; there is no public sign-up.</p>
    </div>
  );
}

function Brand() {
  return (
    <div className="brand">
      <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
        <path d="M4 11h24M2 16h28M6 21h20" />
        <circle cx="16" cy="16" r="3.2" />
      </svg>
      <div>
        <span className="brand-name">Kohra Kavach</span>
        <span className="brand-sub">Yamuna Expressway control room</span>
      </div>
    </div>
  );
}

function Console({ userLabel, onSignOut }: { userLabel?: string; onSignOut?: () => void }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [corridor, setCorridor] = useState<Corridor | null>(null);
  const [corridorError, setCorridorError] = useState("");
  const [filter, setFilter] = useState<VehicleFilter>("all");
  const mapRef = useRef<MapHandle>(null);

  useEffect(() => {
    loadCorridor(config.corridorUrl).then(setCorridor).catch((e) => setCorridorError(String(e.message ?? e)));
  }, []);

  const { status, retryInS } = useKohraFeed(dispatch, { wsUrl: config.wsUrl, mock: config.mock, corridor });

  const shown = useMemo(() => {
    if (filter === "fleet") return state.vehicles.filter((v) => v.kind === "truck" || v.kind === "bus");
    if (filter === "phones") return state.vehicles.filter((v) => !v.sim);
    return state.vehicles;
  }, [state.vehicles, filter]);

  const focus = (t: NonNullable<FeedItem["focus"]>) => mapRef.current?.flyTo(t);

  return (
    <div className="app">
      <header className="top">
        <Brand />
        <LinkPill status={status} retryInS={retryInS} />
        {userLabel && (
          <div className="who">
            <span>{userLabel}</span>
            <button className="quiet" onClick={onSignOut}>Sign out</button>
          </div>
        )}
      </header>

      {config.mock && (
        <p className="demo-note" role="note">
          Demo data: this view is playing the built-in scenario, not the live warning network.
        </p>
      )}
      {corridorError && (
        <p className="demo-note is-alert" role="alert">
          The road outline didn't load ({corridorError}). Check that corridor.geojson is in the build.
        </p>
      )}

      <main className="stage">
        <div className="view">
          <MapView ref={mapRef} corridor={corridor} state={state} vehicles={shown} />
          <div className="strip-wrap">
            <RoadStrip
              lengthM={corridor?.lengthM ?? 165_000}
              state={state}
              vehicles={shown}
              tollPlazasKm={config.tollPlazasKm}
              onFocus={focus}
            />
          </div>
        </div>
        <SidePanel
          state={state}
          allVehicles={state.vehicles}
          filter={filter}
          onFilter={setFilter}
          onFocus={focus}
          mock={config.mock}
        />
      </main>
    </div>
  );
}

function LinkPill({ status, retryInS }: { status: LinkStatus; retryInS: number }) {
  const text = {
    mock: "Demo data",
    connecting: "Connecting to the warning network",
    live: "Live",
    retrying: `Connection lost. Retrying in ${retryInS} s`,
  }[status];
  return (
    <span className={`pill pill-${status}`} role="status">
      <span className="pill-dot" aria-hidden="true" />
      {text}
    </span>
  );
}
