/**
 * Part C (Iqra Afreen): generate the voice pack with Amazon Polly.
 *
 *   npx tsx ai/scripts/voice-pack.ts
 *
 * TODO(C): for each key in VOICE_KEYS and each language (hi, en), synthesise the phrase
 * with Polly and write shared/voice/{lang}/{key}.mp3, plus shared/voice/manifest.json
 * ({ [lang]: { [key]: { text, file } } }). The driver app plays these; until they exist
 * it falls back to the browser's speech.
 */
import { VOICE_KEYS } from "@kohra/shared";

console.log(`${VOICE_KEYS.length} voice keys to generate:\n${VOICE_KEYS.join("\n")}`);
