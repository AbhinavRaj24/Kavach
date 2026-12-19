# Kohra Kavach dashboard (Part B)

Patrol and fleet view of the Yamuna Expressway: live vehicles, fog forecast, fog walls, braking and stopped vehicles, crashes, warning delivery times and a live event feed.

```bash
npm run dev:dashboard        # from the repo root: http://localhost:5175 (built-in demo without VITE_WS_URL)
./scripts/pull-env.sh        # point it at the deployed backend and the map key
./deploy.sh dashboard        # Amplify Hosting
npm test -w @kohra/dashboard
```

- **Live mode:** connects to `VITE_WS_URL` (core's WebSocket), sends `{ action: "join", role: "dashboard" }`, merges the `positions` deltas by vehicle and draws the `event` messages.
- **Demo mode:** used when there's no WebSocket URL, or with `?mock=1`. A yellow banner says so on screen.
- **Map:** Amazon Location Service (Maps v2, Monochrome, dark) with the API key from the ops stack. Without a key it falls back to a darkened OpenStreetMap layer.
- **Corridor and toll plazas:** from `@kohra/shared/corridor`, so chainage matches the warning network.
- **Sign-in:** Cognito, through the Amplify Authenticator, when `VITE_USER_POOL_ID` and `VITE_USER_POOL_CLIENT_ID` are set (`DASHBOARD_AUTH=1 ./scripts/pull-env.sh`).
