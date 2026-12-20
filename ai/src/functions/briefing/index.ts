/**
 * POST /briefing: the pre-trip fog briefing, { dir, departAt, lang } -> { text, audioUrl, segments, sources }.
 *
 * 1. Reads the forecast (forecast#latest, written by the forecast job) and the fog walls and
 *    crashes of the last 24 hours (kohra-incidents, written by ops).
 * 2. Builds about five sentences by rules (../../lib/briefing.ts): fog along the route at
 *    departure, the worst stretch, recent incidents on this carriageway, the best time to leave,
 *    fog-driving advice. Every fact cites its source; nothing calls a road safe or clear.
 * 3. Amazon Polly reads it out (Kajal, Hindi or Indian English); the MP3 goes to S3 and the
 *    response carries a presigned link.
 * 4. Cached per direction, language, half hour of departure, forecast run and newest incident,
 *    so repeats are instant and a new fog wall or crash shows up at once.
 */
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { FORECAST_ITEM_KEY, TABLES, type BriefingResponse, type Dir, type ForecastItem, type Lang } from "@kohra/shared";
import { ddb } from "../../lib/aws";
import { checkBriefing, composeBriefing, type Incident } from "../../lib/briefing";

const polly = new PollyClient({});
const s3 = new S3Client({});

const BRIEFINGS = process.env.BRIEFINGS_TABLE ?? TABLES.briefings;
const INCIDENTS = process.env.INCIDENTS_TABLE ?? TABLES.incidents;
const BUCKET = process.env.AUDIO_BUCKET;
const DAY_MS = 24 * 3600_000;
/** Bump when the wording changes, so cached briefings from older code aren't served. */
const VERSION = "v3";

const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({ statusCode, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

interface Cached {
  cacheKey: string;
  response: Omit<BriefingResponse, "audioUrl">;
  audioKey?: string;
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const now = Date.now();
  let req: { dir?: unknown; departAt?: unknown; lang?: unknown };
  try {
    req = JSON.parse(event.body ?? "{}");
  } catch {
    return json(400, { error: "invalid JSON" });
  }
  const dir = req.dir === 1 || req.dir === -1 ? (req.dir as Dir) : undefined;
  const lang = req.lang === "hi" || req.lang === "en" ? (req.lang as Lang) : undefined;
  const departAt = req.departAt === undefined ? now : Number(req.departAt);
  if (!dir || !lang || !Number.isFinite(departAt) || departAt < now - 6 * 3600_000 || departAt > now + DAY_MS) {
    return json(400, { error: "expected { dir: 1 | -1, lang: 'hi' | 'en', departAt: epoch ms within the next 24 h }" });
  }

  const [forecast, incidents] = await Promise.all([readForecast(), readIncidents(now - DAY_MS)]);
  const newest = incidents.reduce((m, i) => Math.max(m, i.ts), 0);
  const cacheKey = ["brief", VERSION, dir, lang, Math.floor(departAt / 1800_000), forecast?.generatedAt ?? 0, newest].join("#");

  const hit = (await ddb.send(new GetCommand({ TableName: BRIEFINGS, Key: { cacheKey } }))).Item as Cached | undefined;
  if (hit) {
    console.log(JSON.stringify({ msg: "briefing cache hit", cacheKey }));
    return json(200, { ...hit.response, audioUrl: await audioUrl(hit.audioKey) });
  }

  const brief = composeBriefing({ dir, departAt, lang, now, forecast, incidents });
  checkBriefing(brief);
  const response: Omit<BriefingResponse, "audioUrl"> = {
    text: brief.sentences.map((s) => s.text).join(" "),
    segments: brief.segments,
    sources: brief.sources,
  };

  let audioKey: string | undefined;
  try {
    audioKey = await speak(response.text, lang, cacheKey);
  } catch (e) {
    console.error(JSON.stringify({ msg: "briefing audio failed", error: String(e) }));
  }

  await ddb.send(new PutCommand({ TableName: BRIEFINGS, Item: { cacheKey, response, audioKey, ttl: Math.floor(now / 1000) + 3600 } satisfies Cached & { ttl: number } }));
  console.log(JSON.stringify({ msg: "briefing", cacheKey, sentences: brief.sentences.length, sources: brief.sources.length, audio: !!audioKey }));
  return json(200, { ...response, audioUrl: await audioUrl(audioKey) });
}

async function readForecast(): Promise<ForecastItem | undefined> {
  const res = await ddb.send(new GetCommand({ TableName: BRIEFINGS, Key: { cacheKey: FORECAST_ITEM_KEY } }));
  return res.Item as ForecastItem | undefined;
}

/** Fog walls and crashes since `since`. Test runs (ids with "e2e-") are left out. */
async function readIncidents(since: number): Promise<Incident[]> {
  const query = (pk: string) =>
    ddb.send(
      new QueryCommand({
        TableName: INCIDENTS,
        IndexName: "byType",
        KeyConditionExpression: "gsiPk = :pk AND ts >= :since",
        ExpressionAttributeValues: { ":pk": pk, ":since": since },
      }),
    );
  const [walls, crashes] = await Promise.all([query("fog_wall"), query("crash")]);
  const out: Incident[] = [];
  for (const w of walls.Items ?? []) {
    out.push({ kind: "fog_wall", incidentId: w.incidentId, ts: w.ts, dir: w.dir, fromM: Math.min(w.chainageStartM, w.chainageEndM), toM: Math.max(w.chainageStartM, w.chainageEndM) });
  }
  for (const c of crashes.Items ?? []) {
    if (typeof c.chainageM !== "number") continue;
    out.push({ kind: "crash", incidentId: c.incidentId, ts: c.ts, dir: c.dir, fromM: c.chainageM, toM: c.chainageM, status: c.status });
  }
  return out.filter((i) => !String(i.incidentId).includes("e2e-"));
}

async function speak(text: string, lang: Lang, cacheKey: string): Promise<string | undefined> {
  if (!BUCKET) return undefined;
  const res = await polly.send(
    new SynthesizeSpeechCommand({ Engine: "neural", VoiceId: "Kajal", LanguageCode: lang === "hi" ? "hi-IN" : "en-IN", OutputFormat: "mp3", SampleRate: "24000", Text: text }),
  );
  if (!res.AudioStream) return undefined;
  const key = `briefings/${cacheKey.replaceAll("#", "_")}.mp3`;
  await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: await res.AudioStream.transformToByteArray(), ContentType: "audio/mpeg" }));
  return key;
}

async function audioUrl(key: string | undefined): Promise<string | undefined> {
  if (!key || !BUCKET) return undefined;
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn: 3600 });
}
