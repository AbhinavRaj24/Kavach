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
```

To test a listener on the bus: `npm run mock:events -- HardStopConfirmed`.

## Working rules

- Contracts in `shared/` change only through Part A.
- Each part edits only its own folders and works on its own branch.
- Commit small and often.

## Credits

- Road geometry and toll plazas: © OpenStreetMap contributors (ODbL), routed with OSRM.
- AI coding tools used: Claude Code.
