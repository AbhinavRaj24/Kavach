# Kohra Kavach

**When one vehicle stops in fog, every vehicle behind it hears a spoken warning within about a second.**

Fog and mist were behind 15,115 road deaths in India in 2024, many of them in chain pileups on North Indian expressways. Kohra Kavach turns the phones already in vehicles into a warning network. The demo runs on the Yamuna Expressway (Greater Noida to Agra).

Built for WeMakeDevs × AWS Winter Hacks, December 2026.

## How it fits together

```
 phones / simulator ──WebSocket──▶ API Gateway ──▶ Lambda (core) ──▶ DynamoDB (live positions, hazards)
          ▲                                             │
          └───────────── spoken warnings ◀──────────────┤
                                                        ▼
                                               EventBridge (kohra-bus)
                                    ┌───────────────────┼────────────────────┐
                                    ▼                   ▼                    ▼
                           fog-wall detector     crash flow (SNS)     fog briefing (Bedrock, Polly)
                                    └──────────── patrol & fleet dashboard ──┘
```

| Folder | What it is |
|---|---|
| `shared/` | Contracts (`src/types.ts`), names and thresholds (`src/config.ts`), the corridor, a traffic model, local mocks |
| `core/` | WebSocket API, live tables, event bus, warning engine (SAM stack `kohra-core`) |
| `driver-app/` | Phone web app: sensors, voice warnings |
| `simulator/` | Virtual vehicles on the expressway |
| `ops/` | Fog-wall detection, crash flow, incidents (SAM stack `kohra-ops`) |
| `dashboard/` | Patrol and fleet map |
| `ai/` | Fog forecast, Bedrock briefing, Polly voice pack (SAM stack `kohra-ai`) |

## Run it locally

Requires Node 20.19+.

```bash
npm install
npm run mock:ws          # local stand-in for the backend on ws://localhost:8787
npm run dev:dashboard    # http://localhost:5175
npm run dev:driver       # http://localhost:5173
npm run dev:sim          # http://localhost:5174
```

The frontends use the mock unless `VITE_WS_URL` is set. `scripts/pull-env.sh` writes `.env.local` files pointing at the deployed backend; delete them to go back to the mock.

## Deploy

Requires the AWS CLI and SAM CLI, and an AWS profile named `kohra` (region `ap-south-1`).

```bash
./deploy.sh core     # first: creates the event bus and core tables
./deploy.sh ops
./deploy.sh ai
./scripts/pull-env.sh
./deploy.sh driver-app   # Amplify Hosting (HTTPS, needed for phone sensors); also simulator, dashboard
```

## Testing on phones

Open the driver app on each phone and choose **Demo vehicle**: the phone becomes a virtual vehicle on the expressway, at the km and speed you pick, reacting to warnings like a real driver. Put one phone ahead of the others and tap **Brake hard**. Shortcut: `?demo&km=61.5&kmh=70&lang=en`.

## How a warning is triggered

Detection runs on the phone, from GPS speed (about one fix per second). The raw accelerometer is used only for crashes: in published smartphone studies it is a poor braking signal because phones move in hands, pockets and holders.

1. **Braking ahead** (soft): speed falls by 4.5 m/s² or more (about 0.46 g) from 50 km/h or more. Vehicles up to 300 m behind are warned. It becomes **strong** when the braking is 6 m/s² or harder, or when a second vehicle brakes hard nearby.
2. **Vehicle stopped**: from 40 km/h or more to a stop, held for two GPS fixes. Vehicles up to 2 km behind are warned, again at each distance step as they close in. A braking warning is upgraded to this when the vehicle stops.
3. **Crash**: an impact over 4 g is reported at once.

Stops and braking near toll plazas are ignored. Fog walls detected by the ops service warn traffic up to 3 km back.

To test a listener on the bus: `npm run mock:events -- HardStopConfirmed`.

## Working rules

- Contracts in `shared/` change only through Part A.
- Each part edits only its own folders and works on its own branch.
- Commit small and often.

## Credits

- Road geometry and toll plazas: © OpenStreetMap contributors (ODbL), routed with OSRM.
- AI coding tools used: Claude Code.
