import { describe, expect, it } from "vitest";
import { FORECAST_ITEM_KEY, type FogRiskSegment, type ForecastItem, type Lang } from "@kohra/shared";
import { checkBriefing, clock, composeBriefing, hourId, segId, type Incident } from "../src/lib/briefing";
import { HOUR_MS } from "../src/lib/forecast";

// 00:30 UTC = 06:00 IST
const NOW = Date.UTC(2026, 11, 20, 0, 30);
const T0 = Date.UTC(2026, 11, 20, 0);

const seg = (fromKm: number, toKm: number, visibilityM: number, dir: 1 | -1 = 1): FogRiskSegment => ({
  dir,
  fromM: fromKm * 1000,
  toM: toKm * 1000,
  visibilityM,
  risk: visibilityM < 200 ? "very_dense" : visibilityM < 500 ? "dense" : "low",
});

/** Hours of the same road: `dense[h]` lists the dense stretches in hour h (both directions get them). */
function forecast(dense: FogRiskSegment[][]): ForecastItem {
  return {
    cacheKey: FORECAST_ITEM_KEY,
    generatedAt: NOW,
    source: "test",
    ttl: 0,
    hours: dense.map((d, h) => {
      const segs: FogRiskSegment[] = [];
      for (const dir of [1, -1] as const) {
        let at = 0;
        for (const s of d.sort((a, b) => a.fromM - b.fromM)) {
          if (s.fromM > at) segs.push({ dir, fromM: at, toM: s.fromM, visibilityM: 6000, risk: "low" });
          segs.push({ ...s, dir });
          at = s.toM;
        }
        segs.push({ dir, fromM: at, toM: 165_000, visibilityM: 6000, risk: "low" });
      }
      return { t: T0 + h * HOUR_MS, segments: segs };
    }),
  };
}

const wall: Incident = { kind: "fog_wall", incidentId: "fogwall-abc", ts: NOW - 2.5 * HOUR_MS, dir: 1, fromM: 62_000, toM: 63_400 };
const crash: Incident = { kind: "crash", incidentId: "crash-x", ts: NOW - 20 * 60_000, dir: 1, fromM: 88_200, toM: 88_200, status: "escalated" };
const okCrash: Incident = { ...crash, incidentId: "crash-ok", status: "resolved_driver_ok" };
const otherSide: Incident = { ...wall, incidentId: "fogwall-opp", dir: -1 };

const brief = (lang: Lang, f?: ForecastItem, incidents: Incident[] = [], dir: 1 | -1 = 1, departAt = NOW) => composeBriefing({ dir, departAt, lang, now: NOW, forecast: f, incidents });

describe("composeBriefing", () => {
  const f = forecast([[seg(40, 55, 120), seg(90, 100, 350)], [seg(40, 50, 300)], [], []]);

  it("names the dense stretches, the worst one, recent incidents and the best time to leave", () => {
    const b = brief("en", f, [wall, crash, okCrash, otherSide]);
    const text = b.sentences.map((s) => s.text);
    expect(text[0]).toBe("Right now, dense fog is forecast on km 40 to 55 (very dense, visibility about 120 m) and km 90 to 100 (visibility about 350 m).");
    expect(text[1]).toBe("The worst is km 40 to 55: keep under 40 km/h there.");
    expect(text[2]).toBe("In the last 24 hours on this side of the road, a crash was reported at km 88 (in the last hour) and traffic slowed sharply in a fog wall at km 62 to 63 (2 hours ago).");
    expect(text[3]).toBe("If you can wait, leaving at 7:30 am looks better: the forecast then shows no dense fog stretch, against about 25 km of it now.");
    expect(text.at(-1)).toMatch(/^In fog, use low beam/);
    expect(b.sources).toEqual([segId(seg(40, 55, 120)), segId(seg(90, 100, 350)), "crash-x", "fogwall-abc", hourId(T0), hourId(T0 + HOUR_MS), hourId(T0 + 2 * HOUR_MS), hourId(T0 + 3 * HOUR_MS)]);
    expect(b.sources).not.toContain("crash-ok");
    expect(b.sources).not.toContain("fogwall-opp");
    expect(() => checkBriefing(b)).not.toThrow();
  });

  it("describes stretches in the order a Greater Noida-bound driver meets them", () => {
    const b = brief("en", f, [], -1);
    expect(b.sentences[0]!.text).toContain("km 100 to 90 (visibility about 350 m) and km 55 to 40");
    expect(b.segments.every((s) => s.dir === -1)).toBe(true);
  });

  it("sums up many incidents of a kind with the latest one", () => {
    const walls = [0, 1, 2].map((k) => ({ ...wall, incidentId: `fogwall-${k}`, ts: NOW - (k + 3) * HOUR_MS, fromM: (20 + k) * 1000, toM: (21 + k) * 1000 }));
    const crashes = [crash, { ...crash, incidentId: "crash-y", ts: NOW - 5 * HOUR_MS }];
    const en = brief("en", f, [...walls, ...crashes]);
    expect(en.sentences[2]!.text).toBe("In the last 24 hours on this side of the road, 2 crashes were reported, the latest at km 88 (in the last hour) and traffic slowed sharply in fog walls 3 times, the latest at km 20 to 21 (3 hours ago).");
    expect(en.sentences[2]!.sources).toHaveLength(5);
    expect(brief("hi", f, [...walls, ...crashes]).sentences[2]!.text).toBe("पिछले 24 घंटों में इस तरफ़: 2 दुर्घटनाओं की सूचना मिली, सबसे हाल में पिछले एक घंटे में किलोमीटर 88 पर; कोहरे की दीवार में गाड़ियाँ 3 बार अचानक धीमी हुईं, सबसे हाल में 3 घंटे पहले किलोमीटर 20 से 21 पर।");
  });

  it("speaks Hindi", () => {
    const b = brief("hi", f, [wall]);
    expect(b.sentences[0]!.text).toBe("अभी किलोमीटर 40 से 55 तक (बहुत घना, दृश्यता लगभग 120 मीटर) और किलोमीटर 90 से 100 तक (दृश्यता लगभग 350 मीटर) पर घने कोहरे का पूर्वानुमान है।");
    expect(b.sentences[2]!.text).toBe("पिछले 24 घंटों में इस तरफ़: 2 घंटे पहले किलोमीटर 62 से 63 पर कोहरे की दीवार में गाड़ियाँ अचानक धीमी हुईं।");
    expect(() => checkBriefing(b)).not.toThrow();
  });

  it("without dense fog, says what the forecast shows and nothing more", () => {
    const b = brief("en", forecast([[], []]));
    expect(b.sentences.map((s) => s.text)).toEqual([
      "Right now, the forecast shows no dense fog stretch on your route, but winter fog can form quickly, so stay alert.",
      "There have been no reports of fog walls or crashes on this side of the road in the last 24 hours.",
      expect.stringMatching(/^In fog/),
    ]);
    expect(() => checkBriefing(b)).not.toThrow();
    expect(() => checkBriefing(brief("hi", forecast([[], []])))).not.toThrow();
  });

  it("without a forecast, says so", () => {
    const b = brief("en", undefined);
    expect(b.sentences[0]!.text).toMatch(/^No fog forecast is available/);
    expect(b.segments).toEqual([]);
  });

  it("warns when the fog is forecast to spread", () => {
    const b = brief("en", forecast([[], [seg(10, 40, 150)], [seg(10, 60, 150)]]), [], 1, NOW);
    expect(b.sentences.map((s) => s.text)).toContain("Leaving now is better than later: the fog is forecast to spread over the next few hours.");
  });

  it("uses the forecast hour of the departure time", () => {
    const b = brief("en", f, [], 1, NOW + HOUR_MS);
    expect(b.sentences[0]!.text).toBe("At 7 am, dense fog is forecast on km 40 to 50 (visibility about 300 m).");
  });
});

describe("checkBriefing", () => {
  const allowed = new Set(["seg:1:0-10000", "fogwall-abc"]);
  it("rejects a briefing that calls the road clear or safe, in English or Hindi", () => {
    for (const text of ["The road from km 40 to 60 is clear.", "It is safe to drive at 80.", "There is no fog today.", "सड़क साफ़ है।", "आगे कोहरा नहीं है।"]) {
      expect(() => checkBriefing({ allowed, sentences: [{ text, sources: [] }] })).toThrow(/banned/);
    }
  });
  it("rejects a source the data doesn't contain", () => {
    expect(() => checkBriefing({ allowed, sentences: [{ text: "A crash was reported at km 88.", sources: ["crash-999"] }] })).toThrow(/unknown sources/);
  });
});

describe("clock", () => {
  it("gives India time to the quarter hour", () => {
    expect(clock(Date.UTC(2026, 11, 20, 1, 0), "en")).toBe("6:30 am");
    expect(clock(Date.UTC(2026, 11, 20, 8, 40), "en")).toBe("2:15 pm");
    expect(clock(Date.UTC(2026, 11, 20, 1, 0), "hi")).toBe("सुबह 6:30 बजे");
    expect(clock(Date.UTC(2026, 11, 20, 15, 30), "hi")).toBe("रात 9 बजे");
  });
});
