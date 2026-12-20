/**
 * The pre-trip fog briefing, built from data by rules: about five sentences in Hindi or English.
 *
 * Every sentence that states a fact carries the ids it was built from (forecast stretches,
 * forecast hours, incidents), so nothing is said that the data doesn't show. It never calls a
 * road safe or clear: a stretch without dense fog in the forecast is described as exactly that.
 */
import { FOG, type Dir, type FogRiskSegment, type ForecastItem, type Lang } from "@kohra/shared";
import { hourAt, HOUR_MS } from "./forecast";

export interface Incident {
  kind: "fog_wall" | "crash";
  incidentId: string;
  /** epoch ms */
  ts: number;
  dir: Dir;
  fromM: number;
  toM: number;
  status?: string;
}

export interface Sentence {
  text: string;
  sources: string[];
}

export interface BriefingInput {
  dir: Dir;
  /** epoch ms */
  departAt: number;
  lang: Lang;
  now: number;
  forecast?: ForecastItem;
  incidents: Incident[];
}

export interface Briefing {
  sentences: Sentence[];
  /** the forecast at departure, this direction */
  segments: FogRiskSegment[];
  sources: string[];
  /** every source id the data offers: a briefing may cite only these */
  allowed: Set<string>;
}

const MAX_STRETCHES = 4;
/** A later hour is "better" if it has at least this many fewer km of dense fog (very dense counts double). */
const BETTER_BY_KM = 5;

export const segId = (s: FogRiskSegment) => `seg:${s.dir}:${s.fromM}-${s.toM}`;
export const hourId = (t: number) => `forecast@${new Date(t).toISOString().slice(0, 13)}h`;

const km = (m: number) => Math.round(m / 1000);
/** A stretch in the order the driver meets it. */
const range = (fromM: number, toM: number, dir: Dir) => (dir === 1 ? [km(fromM), km(toM)] : [km(toM), km(fromM)]) as [number, number];

/** Clock time in India, to the quarter hour: "6:30 am" / "सुबह 6:30 बजे". */
export function clock(t: number, lang: Lang): string {
  const q = Math.round(t / (15 * 60_000)) * 15 * 60_000;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: false }).formatToParts(q);
  const h = Number(parts.find((p) => p.type === "hour")?.value) % 24;
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  const h12 = h % 12 || 12;
  const hm = m === "00" ? `${h12}` : `${h12}:${m}`;
  if (lang === "en") return `${hm} ${h < 12 ? "am" : "pm"}`;
  const part = h >= 4 && h < 12 ? "सुबह" : h >= 12 && h < 16 ? "दोपहर" : h >= 16 && h < 20 ? "शाम" : "रात";
  return `${part} ${hm} बजे`;
}

function list(items: string[], lang: Lang): string {
  if (items.length <= 1) return items[0] ?? "";
  const and = lang === "en" ? " and " : " और ";
  return `${items.slice(0, -1).join(", ")}${and}${items[items.length - 1]}`;
}

/** Dense km in an hour for one direction; very dense counts double. */
function fogScore(segments: FogRiskSegment[], dir: Dir): { score: number; km: number } {
  let score = 0;
  let total = 0;
  for (const s of segments) {
    if (s.dir !== dir || s.risk === "low") continue;
    const len = (s.toM - s.fromM) / 1000;
    total += len;
    score += s.risk === "very_dense" ? 2 * len : len;
  }
  return { score, km: Math.round(total) };
}

export function composeBriefing(input: BriefingInput): Briefing {
  const { dir, departAt, lang, now, forecast } = input;
  const en = lang === "en";
  const sentences: Sentence[] = [];
  const allowed = new Set<string>();

  const isNow = Math.abs(departAt - now) < 10 * 60_000;
  const when = isNow ? (en ? "Right now" : "अभी") : en ? `At ${clock(departAt, lang)}` : clock(departAt, lang);

  /* 1-2. Fog along the route at departure */
  const h0 = forecast ? hourAt(forecast.hours, departAt) : undefined;
  const segments = (h0?.segments ?? []).filter((s) => s.dir === dir).sort((a, b) => (a.fromM - b.fromM) * dir);
  segments.forEach((s) => allowed.add(segId(s)));
  forecast?.hours.forEach((h) => allowed.add(hourId(h.t)));

  if (!h0 || !segments.length) {
    sentences.push({
      text: en
        ? "No fog forecast is available for this trip right now, so assume fog can form anywhere on the expressway."
        : "इस यात्रा के लिए अभी कोहरे का पूर्वानुमान उपलब्ध नहीं है, इसलिए मानकर चलें कि एक्सप्रेसवे पर कहीं भी कोहरा हो सकता है।",
      sources: [],
    });
  } else {
    const dense = segments.filter((s) => s.risk !== "low");
    if (dense.length) {
      const shown = dense.slice(0, MAX_STRETCHES);
      const items = shown.map((s) => {
        const [a, b] = range(s.fromM, s.toM, dir);
        const very = s.risk === "very_dense";
        return en
          ? `km ${a} to ${b} (${very ? "very dense, " : ""}visibility about ${s.visibilityM} m)`
          : `किलोमीटर ${a} से ${b} तक (${very ? "बहुत घना, " : ""}दृश्यता लगभग ${s.visibilityM} मीटर)`;
      });
      const more = dense.length - shown.length;
      if (more) items.push(en ? `${more} more stretch${more > 1 ? "es" : ""}` : `${more} और हिस्सों`);
      sentences.push({
        text: en ? `${when}, dense fog is forecast on ${list(items, lang)}.` : `${when} ${list(items, lang)} पर घने कोहरे का पूर्वानुमान है।`,
        sources: dense.map(segId),
      });
      const worst = dense.reduce((w, s) => (s.visibilityM < w.visibilityM ? s : w));
      const [a, b] = range(worst.fromM, worst.toM, dir);
      const kmh = worst.risk === "very_dense" ? FOG.veryDenseKmh : FOG.denseKmh;
      sentences.push({
        text: en
          ? `The worst is km ${a} to ${b}: keep under ${kmh} km/h there.`
          : `सबसे ख़राब हिस्सा किलोमीटर ${a} से ${b} तक है: वहाँ रफ़्तार ${kmh} से कम रखें।`,
        sources: [segId(worst)],
      });
    } else {
      sentences.push({
        text: en
          ? `${when}, the forecast shows no dense fog stretch on your route, but winter fog can form quickly, so stay alert.`
          : `${isNow ? "अभी के" : `${clock(departAt, lang)} के`} पूर्वानुमान में आपके रास्ते पर घने कोहरे वाला कोई हिस्सा दर्ज नहीं है, पर सर्दियों में कोहरा अचानक बन सकता है, सावधान रहें।`,
        sources: segments.map(segId),
      });
    }
  }

  /* 3. What happened on this carriageway in the last 24 hours */
  const recent = input.incidents
    .filter((i) => i.dir === dir && now - i.ts <= 24 * HOUR_MS && i.status !== "resolved_driver_ok")
    .sort((a, b) => b.ts - a.ts);
  recent.forEach((i) => allowed.add(i.incidentId));
  allowed.add("incidents:24h");
  if (recent.length) {
    // Crashes first, then fog walls; each as a count with the most recent place and time.
    const items: string[] = [];
    for (const kind of ["crash", "fog_wall"] as const) {
      const of = recent.filter((i) => i.kind === kind);
      const last = of[0];
      if (!last) continue;
      const n = of.length;
      const hours = Math.floor((now - last.ts) / HOUR_MS);
      const ago = hours < 1 ? (en ? "in the last hour" : "पिछले एक घंटे में") : en ? `${hours} hour${hours > 1 ? "s" : ""} ago` : `${hours} घंटे पहले`;
      const [a, b] = range(last.fromM, last.toM, dir);
      const at = a === b ? (en ? `km ${a}` : `किलोमीटर ${a}`) : en ? `km ${a} to ${b}` : `किलोमीटर ${a} से ${b}`;
      if (kind === "crash") {
        items.push(
          n === 1
            ? en ? `a crash was reported at ${at} (${ago})` : `${ago} ${at} पर दुर्घटना की सूचना मिली`
            : en ? `${n} crashes were reported, the latest at ${at} (${ago})` : `${n} दुर्घटनाओं की सूचना मिली, सबसे हाल में ${ago} ${at} पर`,
        );
      } else {
        items.push(
          n === 1
            ? en ? `traffic slowed sharply in a fog wall at ${at} (${ago})` : `${ago} ${at} पर कोहरे की दीवार में गाड़ियाँ अचानक धीमी हुईं`
            : en ? `traffic slowed sharply in fog walls ${n} times, the latest at ${at} (${ago})` : `कोहरे की दीवार में गाड़ियाँ ${n} बार अचानक धीमी हुईं, सबसे हाल में ${ago} ${at} पर`,
        );
      }
    }
    sentences.push({
      text: en ? `In the last 24 hours on this side of the road, ${list(items, lang)}.` : `पिछले 24 घंटों में इस तरफ़: ${items.join("; ")}।`,
      sources: recent.map((i) => i.incidentId),
    });
  } else {
    sentences.push({
      text: en
        ? "There have been no reports of fog walls or crashes on this side of the road in the last 24 hours."
        : "पिछले 24 घंटों में इस तरफ़ कोहरे की दीवार या दुर्घटना की कोई सूचना नहीं मिली है।",
      sources: ["incidents:24h"],
    });
  }

  /* 4. Best time to leave, over the next three hours of the forecast */
  if (forecast && h0) {
    const hours = forecast.hours.filter((h) => h.t >= h0.t && h.t <= h0.t + 3 * HOUR_MS);
    if (hours.length > 1) {
      const scored = hours.map((h) => ({ t: h.t, ...fogScore(h.segments, dir) }));
      const first = scored[0]!;
      const best = scored.reduce((b, s) => (s.score < b.score ? s : b));
      const worst = scored.reduce((w, s) => (s.score > w.score ? s : w));
      const sources = scored.map((s) => hourId(s.t));
      if (best.t !== first.t && first.score - best.score >= BETTER_BY_KM) {
        const at = clock(best.t, lang);
        sentences.push({
          text:
            best.km === 0
              ? en
                ? `If you can wait, leaving at ${at} looks better: the forecast then shows no dense fog stretch, against about ${first.km} km of it ${isNow ? "now" : `at ${clock(departAt, lang)}`}.`
                : `अगर रुक सकें तो ${at} निकलना बेहतर है: तब के पूर्वानुमान में घने कोहरे वाला कोई हिस्सा दर्ज नहीं है, जबकि ${isNow ? "अभी" : clock(departAt, lang)} लगभग ${first.km} किलोमीटर में है।`
              : en
                ? `If you can wait, leaving at ${at} means less dense fog: about ${best.km} km of it instead of ${first.km} km.`
                : `अगर रुक सकें तो ${at} निकलें: घना कोहरा लगभग ${first.km} की जगह ${best.km} किलोमीटर में होगा।`,
          sources,
        });
      } else if (best.t === first.t && worst.score - first.score >= BETTER_BY_KM) {
        sentences.push({
          text: en
            ? `Leaving ${isNow ? "now" : `at ${clock(departAt, lang)}`} is better than later: the fog is forecast to spread over the next few hours.`
            : `${isNow ? "अभी" : clock(departAt, lang)} निकलना बाद में निकलने से बेहतर है: अगले कुछ घंटों में कोहरा फैलने का पूर्वानुमान है।`,
          sources,
        });
      } else if (first.score > 0) {
        sentences.push({
          text: en ? "The fog forecast stays about the same over the next three hours." : "अगले तीन घंटों में कोहरे का पूर्वानुमान लगभग एक जैसा है।",
          sources,
        });
      }
    }
  }

  /* 5. Advice, always */
  sentences.push({
    text: en
      ? "In fog, use low beam and fog lamps, keep a long gap, and never stop on the carriageway; Kohra Kavach will warn you about vehicles stopped ahead."
      : "कोहरे में लो बीम और फ़ॉग लैंप जलाएँ, आगे की गाड़ी से ज़्यादा दूरी रखें और सड़क पर कभी न रुकें; कोहरा कवच आपको आगे रुकी गाड़ियों की चेतावनी देगा।",
    sources: [],
  });

  const sources = [...new Set(sentences.flatMap((s) => s.sources))];
  return { sentences, segments, sources, allowed };
}

/** Phrases a fog briefing must never use: no promise that a road is safe or free of fog. */
const BANNED = [/\bsafe(ly)?\b/i, /\bclear\b/i, /\bno fog\b/i, /\bfog[- ]free\b/i, /सुरक्षित/, /साफ़|साफ/, /कोहरा नहीं/];

/** Throws if the briefing promises safety or cites something the data doesn't contain. */
export function checkBriefing(b: Pick<Briefing, "sentences" | "allowed">): void {
  for (const s of b.sentences) {
    const bad = BANNED.find((re) => re.test(s.text));
    if (bad) throw new Error(`briefing uses a banned phrase (${bad}): ${s.text}`);
    const unknown = s.sources.filter((id) => !b.allowed.has(id));
    if (unknown.length) throw new Error(`briefing cites unknown sources ${unknown.join(", ")}`);
  }
}
