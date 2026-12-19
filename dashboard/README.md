# Kohra Kavach dashboard (Part B)

Patrol and fleet view of the Yamuna Expressway: live vehicles, fog forecast, fog walls, stopped vehicles, crashes, warning delivery times and a live event feed. Deploy guide: `../DEPLOY.md`.

```bash
npm ci
npm run dev              # http://localhost:5173/?mock=1 runs the built-in demo scenario
./scripts/write-env.sh   # fill .env.production.local from AWS (SSM + map key)
npm run build
AMPLIFY_APP_ID=... ./scripts/deploy-amplify.sh
```

- **Live mode:** connects to `VITE_WS_URL` (Part A's WebSocket), sends `{ action: "join", role: "dashboard" }`, and draws the `positions` and `event` messages.
- **Demo mode:** used when there's no WebSocket URL, or with `?mock=1`. A yellow banner says so on screen.
- **Map:** Amazon Location Service (Maps v2, Monochrome, dark) with the API key from the ops stack. Without a key it falls back to a darkened OpenStreetMap layer for local work.
- **Sign-in:** Cognito, through the Amplify Authenticator. It's switched off when no user pool is configured.
- **Corridor:** `npm run dev` and `npm run build` copy `../shared/corridor/yamuna.geojson` into `public/` when it exists.
