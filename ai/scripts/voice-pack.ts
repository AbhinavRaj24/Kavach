/**
 * The voice pack: every spoken warning, recorded once with Amazon Polly (neural voice Kajal,
 * which speaks both Hindi and Indian English).
 *
 *   npm run voice-pack -w @kohra/ai            (AWS profile "kohra", or set AWS_PROFILE)
 *
 * Writes shared/voice/{hi,en}/{key}.mp3 and shared/voice/manifest.json
 * ({ [lang]: { [key]: { text, file } } }). The driver app serves shared/voice and plays these;
 * a key without a clip falls back to the browser's speech. Re-run after changing VOICE_KEYS or a phrase.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { fromIni } from "@aws-sdk/credential-providers";
import { AWS_PROFILE, AWS_REGION, VOICE_KEYS, type Lang } from "@kohra/shared";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../../shared/voice");

/* ---------------- phrases ---------------- */

const DIST: Record<number, [en: string, hi: string]> = {
  3000: ["3 kilometres", "तीन किलोमीटर"],
  2000: ["2 kilometres", "दो किलोमीटर"],
  1500: ["one and a half kilometres", "डेढ़ किलोमीटर"],
  1000: ["1 kilometre", "एक किलोमीटर"],
  700: ["700 metres", "सात सौ मीटर"],
  500: ["500 metres", "पाँच सौ मीटर"],
  300: ["300 metres", "तीन सौ मीटर"],
  200: ["200 metres", "दो सौ मीटर"],
  150: ["150 metres", "डेढ़ सौ मीटर"],
  100: ["100 metres", "सौ मीटर"],
};

/** Close enough that the advice becomes "brake now". */
const CLOSE_M = 200;

const FIXED: Record<string, [en: string, hi: string]> = {
  slow_to_40: ["Slow to 40.", "रफ़्तार चालीस करें।"],
  slow_to_30: ["Slow to 30.", "रफ़्तार तीस करें।"],
  fog_mode_on: ["Dense fog stretch. Fog mode on. Low beam, keep your distance.", "घने कोहरे का इलाका। फ़ॉग मोड चालू। लो बीम जलाएँ, दूरी बनाए रखें।"],
  fog_mode_off: ["Leaving the fog stretch. Fog mode off. Stay alert.", "कोहरे का इलाका ख़त्म। फ़ॉग मोड बंद। सावधान रहें।"],
  kavach_on: ["Kohra Kavach is on.", "कोहरा कवच चालू है।"],
  are_you_ok: ["Are you OK? Tap the button if you are.", "क्या आप ठीक हैं? ठीक हैं तो बटन दबाएँ।"],
  help_notified: ["Help has been notified. Stay in your vehicle if it is safe.", "मदद को सूचना दे दी गई है। हो सके तो गाड़ी में ही रहें।"],
};

/** The phrase for a voice key, e.g. "stopped_500" or "braking_strong_150". */
export function phraseFor(key: string, lang: Lang): string {
  const fixed = FIXED[key];
  if (fixed) return lang === "en" ? fixed[0] : fixed[1];

  const m = /^(stopped|crash|fogwall|braking_strong|braking)_(\d+)$/.exec(key);
  const d = m && DIST[Number(m[2])];
  if (!m || !d) throw new Error(`no phrase for voice key ${key}`);
  const metres = Number(m[2]);
  const [en, hi] = d;
  const close = metres <= CLOSE_M;
  switch (m[1]) {
    case "stopped":
      return lang === "en"
        ? `Vehicle stopped ahead, ${en}. ${close ? "Brake now." : "Slow to 30."}`
        : `आगे गाड़ी रुकी है, ${hi}। ${close ? "अभी ब्रेक लगाएँ।" : "रफ़्तार तीस करें।"}`;
    case "crash":
      return lang === "en"
        ? `Crash ahead, ${en}. ${close ? "Brake now." : "Slow to 30."}`
        : `आगे दुर्घटना, ${hi}। ${close ? "अभी ब्रेक लगाएँ।" : "रफ़्तार तीस करें।"}`;
    case "fogwall":
      return lang === "en" ? `Wall of thick fog ahead, ${en}. Slow down, low beam on.` : `आगे घने कोहरे की दीवार, ${hi}। धीरे करें, लो बीम जलाएँ।`;
    case "braking_strong":
      return lang === "en" ? `Hard braking ahead, ${en}. Slow down now.` : `आगे तेज़ ब्रेक, ${hi}। अभी धीरे करें।`;
    default:
      return lang === "en" ? `Vehicles braking ahead, ${en}. Ease off.` : `आगे गाड़ियाँ ब्रेक लगा रही हैं, ${hi}। रफ़्तार कम करें।`;
  }
}

/* ---------------- recording ---------------- */

async function main() {
  const polly = new PollyClient({ region: AWS_REGION, credentials: fromIni({ profile: process.env.AWS_PROFILE ?? AWS_PROFILE }) });
  const manifest: Record<Lang, Record<string, { text: string; file: string }>> = { hi: {}, en: {} };

  for (const lang of ["hi", "en"] as Lang[]) {
    mkdirSync(join(OUT, lang), { recursive: true });
    for (const key of VOICE_KEYS) {
      const text = phraseFor(key, lang);
      const res = await polly.send(
        new SynthesizeSpeechCommand({ Engine: "neural", VoiceId: "Kajal", LanguageCode: lang === "hi" ? "hi-IN" : "en-IN", OutputFormat: "mp3", SampleRate: "24000", Text: text }),
      );
      if (!res.AudioStream) throw new Error(`Polly returned no audio for ${lang}/${key}`);
      const file = `${lang}/${key}.mp3`;
      writeFileSync(join(OUT, file), await res.AudioStream.transformToByteArray());
      manifest[lang][key] = { text, file };
      console.log(`${file}  ${text}`);
    }
  }
  writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\n${VOICE_KEYS.length * 2} clips and manifest.json in shared/voice`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
