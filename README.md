# Kohra Kavach

**When one vehicle stops in fog, every vehicle behind it hears a spoken warning within about a second.**

Fog and mist were behind 15,115 road deaths in India in 2024, many of them in chain pileups on North Indian expressways. Kohra Kavach turns the phones already in vehicles into a warning network. The demo runs on the Yamuna Expressway (Greater Noida to Agra).

Built by team Alpha_Beta for WeMakeDevs × AWS Winter Hacks, December 2026.

## Try it live

Demo video (under 3 minutes): https://youtu.be/TnDNRfuUDxY

| App | Link | What to do |
|---|---|---|
| Driver app | https://main.d3h00p21i55ll0.amplifyapp.com | Choose **Demo vehicle** and start a drive. Open it on two phones and tap **Brake hard** on the one in front |
| Simulator | https://simulator.d3h00p21i55ll0.amplifyapp.com | Pick a scene (`?scene=stop`, `?scene=fogwall`, `?scene=crash`) |
| Dashboard | https://dashboard.d3h00p21i55ll0.amplifyapp.com | Keep it open next to the simulator or phones: the same events appear live |

## How it fits together

```
 phones / simulator ──WebSocket──▶ API Gateway ──▶ Lambda (core) ──▶ DynamoDB (live positions, hazards)
          ▲                                             │
          └───────────── spoken warnings ◀──────────────┤
                                                        ▼
                                               EventBridge (kohra-bus)
                                    ┌───────────────────┼────────────────────┐
                                    ▼                   ▼                    ▼
                           fog-wall detector  crash flow (Step Functions,  fog forecast + briefing (Polly)
                                                  SNS patrol, SES family)
                                    └──────────── patrol & fleet dashboard ──┘
```

AWS services: API Gateway (WebSocket and HTTP APIs), Lambda, DynamoDB, EventBridge (bus and Scheduler), Step Functions, SNS, SES, Polly, S3, Location Service, Cognito, Systems Manager Parameter Store and Amplify Hosting, deployed as three SAM stacks in ap-south-1 (Mumbai).

| Folder | What it is |
|---|---|
| `shared/` | Contracts (`src/types.ts`), names and thresholds (`src/config.ts`), the corridor, a traffic model, local mocks |
| `core/` | WebSocket API, live tables, event bus, warning engine (SAM stack `kohra-core`) |
| `driver-app/` | Phone web app: sensors, voice warnings |
| `simulator/` | Virtual vehicles on the expressway: scripted demo scenes, with and without the app side by side |
| `ops/` | Fog-wall detection, crash flow, incidents, dashboard sign-in and map key (SAM stack `kohra-ops`) |
| `dashboard/` | Patrol and fleet control room: Amazon Location map, road strip, live event feed |
| `ai/` | Fog forecast, pre-trip briefing, Polly voice pack (SAM stack `kohra-ai`) |

## Run it locally

Requires Node 20.19+.

```bash
npm install
npm run mock:ws          # local stand-in for the backend on ws://localhost:8787
npm run dev:dashboard    # http://localhost:5175
npm run dev:driver       # http://localhost:5173
npm run dev:sim          # http://localhost:5174
```

The driver app and simulator use the mock unless `VITE_WS_URL` is set. The dashboard plays its own built-in demo scenario when `VITE_WS_URL` is empty (or with `?mock=1`). `scripts/pull-env.sh` writes `.env.local` files pointing at the deployed backend; delete them to go back to the mock.

Tests: `npm test -w @kohra/ops`, `npm test -w @kohra/dashboard`, `npm test -w @kohra/ai`, and against the deployed backend `npm run e2e -w @kohra/core`.

## Deploy

Requires the AWS CLI and SAM CLI, and an AWS profile named `kohra` (region `ap-south-1`).

```bash
./deploy.sh core     # first: creates the event bus and core tables
PATROL_EMAIL=patrol@example.com ./deploy.sh ops   # patrol alerts; confirm the email AWS sends
./deploy.sh ai
./scripts/pull-env.sh
./deploy.sh driver-app   # Amplify Hosting (HTTPS, needed for phone sensors); also simulator, dashboard
```

`./deploy.sh ops` keeps the values it was last deployed with unless you set them again: `PATROL_EMAIL`, `ALERTS_FROM_EMAIL` (a verified SES sender for family emails; in the SES sandbox the recipient must be verified too) and `MAP_REFERERS` (sites allowed to use the map key, e.g. `https://main.<id>.amplifyapp.com/*,http://localhost:5175/*`). To test the ops stack on the bus: `npm run test-events -w @kohra/ops -- fogwall` (also `crash`, `crash-ok`).

The dashboard has Cognito sign-in built in. It is off by default so anyone with the link can watch; `DASHBOARD_AUTH=1 ./scripts/pull-env.sh` before `./deploy.sh dashboard` turns it on (create users with `aws cognito-idp admin-create-user`).

## Fog forecast, fog mode and voice

- **Forecast**: every 30 minutes a Lambda in `kohra-ai` gets the hourly visibility forecast for the next 12 hours from [Open-Meteo](https://open-meteo.com) at 17 points along the expressway (one per 10 km). Under 500 m is *dense* and under 200 m *very dense* (IMD calls 200-500 m moderate fog; at expressway speeds both need care). It stores the forecast for the briefing and puts `FogRiskUpdated` on the bus with the current hour.
- **Fog mode**: core keeps the latest fog risk. When a phone enters a dense stretch for its direction it gets `fog_mode` (spoken: fog mode on, low beam, keep your distance; advice 60 km/h, or 40 in very dense fog), and again when it leaves. The dashboard draws the stretches.
- **Demo fog**: the real forecast is often clear. `ai/scripts/fog-demo.sh 40 55 120` lays a fog bank from km 40 to 55 with 120 m visibility over it for 2 hours (`ai/scripts/fog-demo.sh clear` removes it).
- **Voice pack**: every spoken warning is recorded once with Amazon Polly (neural voice Kajal, Hindi and Indian English) into `shared/voice`: `npm run voice-pack -w @kohra/ai`. The driver app plays these clips and falls back to the browser's speech for anything missing.
- **Pre-trip briefing**: on the driver app's start screen, pick a direction and when you'll leave (now, or in 1-3 hours). `POST /briefing` answers with about five sentences in Hindi or English, read out by Polly: where dense fog is forecast along your route, the worst stretch and its speed, fog walls and crashes reported on that side of the road in the last 24 hours, whether leaving later would mean less fog, and fog-driving advice. It is built from the data by rules, not generated: every sentence lists the forecast stretches, forecast hours or incident ids it came from (`sources`), and a check rejects any briefing that calls a road safe or clear or cites something the data doesn't contain. Responses are cached per direction, language, half hour, forecast run and newest incident.

## Demo scenes (simulator)

The simulator runs the same traffic twice, one strip above the other: **without the app** (nobody connected, drivers see only as far as the fog allows) and **with Kohra Kavach** (every vehicle on the live network, reacting to the spoken warnings). Pick a scene, or open it directly with `?scene=`:

| Scene | What happens |
|---|---|
| `?scene=stop` | A vehicle stops in 50 m fog. Without the app the traffic behind piles up; with it, everyone is warned within a second and stops in time |
| `?scene=fogwall` | A fog wall across the road. The first vehicles brake hard entering it, the ops service marks the wall, and traffic up to 3 km back slows down before reaching it |
| `?scene=crash` | A car crashes. The phone asks "Are you OK?"; answer from the simulator, or wait 20 s and the patrol is emailed and the phone is told help is on the way |

Each run uses the next free stretch of the expressway, so retakes don't meet hazards left by the previous run. Keep the dashboard open next to it: the same events appear there live. The vehicles are simulated.

## Testing on phones

Open the driver app (https://main.d3h00p21i55ll0.amplifyapp.com) on each phone. On the start screen:

- **Language**: हिन्दी or English, for the voice and the screen.
- **Mode**:
  - **Real GPS** uses the phone's own position and speed, for a real drive.
  - **Demo vehicle** makes the phone a virtual vehicle on the expressway at the km, speed and direction you pick. It reacts to warnings like a real driver, so you can test at a desk.
- **Family email for crash alerts** (optional): who is emailed with the patrol if you don't answer after a crash.
- **Before you leave: fog briefing**: pick a direction and when you'll leave (now, or in 1-3 hours), then tap **Get briefing** to hear it.

Tap **Start drive**. The phone says "Kohra Kavach is on". The top line shows the connection and speed (`connected · 70 km/h`), or the GPS error if there is no fix. After that the driver doesn't touch anything: warnings are spoken, with the distance in large type.

**Stopped vehicle**:
1. Start two or more phones as demo vehicles, the first one a little ahead (e.g. km 61.5 and 60.5).
2. Tap **Brake hard** on the front phone. The phones behind are warned within a second and again as they close in.
3. **Drive on** moves it off again, and the phones behind stop being warned about it.

Shortcut: `?demo&km=61.5&kmh=70&lang=en`.

**Crash**:
1. After **Start drive**, drop the phone firmly onto a pillow or bed (over 4 g).
2. The screen asks **"Are you OK?"** with a 20-second countdown. Tap **I'm OK** to cancel.
3. Or let it run out: the highway patrol (and the family email, if given) is emailed the location, and the phone says help has been notified.

**Fog mode**: lay demo fog over a stretch (`ai/scripts/fog-demo.sh 40 55 120`) and drive a demo vehicle into it from km 38.

## How a warning is triggered

Detection runs on the phone, from GPS speed (about one fix per second). The raw accelerometer is used only for crashes: in published smartphone studies it is a poor braking signal because phones move in hands, pockets and holders.

1. **Braking ahead** (soft): speed falls by 4.5 m/s² or more (about 0.46 g) from 50 km/h or more. Vehicles up to 300 m behind are warned. It becomes **strong** when the braking is 6 m/s² or harder, or when a second vehicle brakes hard nearby.
2. **Vehicle stopped**: from 40 km/h or more to a stop, held for two GPS fixes. Vehicles up to 2 km behind are warned, again at each distance step as they close in. A braking warning is upgraded to this when the vehicle stops.
3. **Crash**: an impact over 4 g is reported at once. The phone asks "Are you OK?" out loud and on screen, with a 20-second countdown and an **I'm OK** button. With no answer, a Step Functions flow emails the highway patrol and the family contact entered in the app, and the phone says help has been notified.

Stops and braking near toll plazas are ignored. When three or more vehicles slow sharply within 500 m and 2 minutes, the ops service marks a fog wall and traffic up to 3 km back is told to slow to 40 (or 30) km/h.

To test a listener on the bus: `npm run mock:events -- HardStopConfirmed`.

## Credits

- Road geometry and toll plazas: © OpenStreetMap contributors (ODbL), routed with OSRM.
- Visibility forecast: [Open-Meteo](https://open-meteo.com) (CC BY 4.0).
- AI coding tools used: Claude Code.
