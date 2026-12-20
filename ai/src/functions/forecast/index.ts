/**
 * Fog forecast feed. Runs every 30 minutes.
 *
 * 1. Hourly visibility for the next 12 hours from Open-Meteo, at 17 points along the corridor.
 * 2. Writes the whole forecast to the briefings table (FORECAST_ITEM_KEY) for the briefing.
 * 3. Emits FogRiskUpdated with the current hour: core turns on fog mode for vehicles in dense
 *    stretches, and dashboards draw the stretches.
 *
 * Demo: invoke it by hand with { "demoFog": [{ "fromKm": 40, "toKm": 55, "visibilityM": 120, "hours": 2 }] }
 * to lay a fog bank over the forecast. It is kept (forecast#demo) and applied on every run until
 * it expires. { "demoFog": [] } clears it. See ai/scripts/fog-demo.sh.
 */
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { BUS_NAME, FORECAST_ITEM_KEY, TABLES, type EventDetails, type ForecastItem } from "@kohra/shared";
import { PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { ddb, eb } from "../../lib/aws";
import { buildHours, emptyForecast, hourAt, openMeteoUrl, parseOpenMeteo, samplePoints, type DemoFog, type Visibility } from "../../lib/forecast";

const HOURS = 12;
const DEMO_KEY = "forecast#demo";
/** FogRiskUpdated stays valid a little past the next run, so one failed run doesn't drop fog mode. */
const VALID_FOR_MS = 45 * 60_000;

interface DemoInput {
  fromKm: number;
  toKm: number;
  visibilityM: number;
  /** how long it lasts, default 2 */
  hours?: number;
}

type Input = { demoFog?: DemoInput[] } | Record<string, unknown>;

export async function handler(event: Input = {}): Promise<{ source: string; hours: number; denseNow: number }> {
  const now = Date.now();
  const table = process.env.BRIEFINGS_TABLE ?? TABLES.briefings;
  const ttl = (s: number) => Math.floor(now / 1000) + s;

  // The demo fog bank: set or cleared by a manual invoke, otherwise whatever is stored.
  let demo: DemoFog[];
  if (Array.isArray(event.demoFog)) {
    demo = (event.demoFog as DemoInput[]).map((d) => ({
      fromKm: Number(d.fromKm),
      toKm: Number(d.toKm),
      visibilityM: Number(d.visibilityM),
      until: now + (Number(d.hours) || 2) * 3600_000,
    }));
    if (demo.some((d) => !Number.isFinite(d.fromKm) || !Number.isFinite(d.toKm) || !(d.visibilityM >= 0))) throw new Error("demoFog needs fromKm, toKm, visibilityM");
    await ddb.send(new PutCommand({ TableName: table, Item: { cacheKey: DEMO_KEY, fog: demo, ttl: ttl(24 * 3600) } }));
  } else {
    const stored = await ddb.send(new GetCommand({ TableName: table, Key: { cacheKey: DEMO_KEY } }));
    demo = (stored.Item?.fog as DemoFog[] | undefined) ?? [];
  }
  demo = demo.filter((d) => d.until > now);

  const points = samplePoints();
  let forecast: Visibility;
  let source = "open-meteo";
  try {
    const res = await fetch(openMeteoUrl(points, HOURS), { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    forecast = parseOpenMeteo(await res.json(), points.length);
  } catch (e) {
    console.error(JSON.stringify({ msg: "forecast fetch failed", error: String(e) }));
    if (!demo.length) throw e;
    forecast = emptyForecast(points, now, HOURS);
    source = "demo";
  }
  if (demo.length && source === "open-meteo") source = "open-meteo+demo";

  const hours = buildHours(points, forecast, demo);
  const item: ForecastItem = { cacheKey: FORECAST_ITEM_KEY, generatedAt: now, source, hours, ttl: ttl(6 * 3600) };
  await ddb.send(new PutCommand({ TableName: table, Item: item }));

  const current = hourAt(hours, now);
  const detail: EventDetails["FogRiskUpdated"] = { validUntil: now + VALID_FOR_MS, segments: current?.segments ?? [] };
  await eb.send(
    new PutEventsCommand({ Entries: [{ EventBusName: BUS_NAME, Source: "kohra.ai", DetailType: "FogRiskUpdated", Detail: JSON.stringify(detail) }] }),
  );

  const denseNow = detail.segments.filter((s) => s.risk !== "low" && s.dir === 1).length;
  const minVis = Math.min(...detail.segments.map((s) => s.visibilityM));
  console.log(JSON.stringify({ msg: "forecast", source, hours: hours.length, segments: detail.segments.length, denseNow, minVisibilityM: minVis, demo: demo.length }));
  return { source, hours: hours.length, denseNow };
}
