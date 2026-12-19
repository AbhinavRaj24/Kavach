/**
 * Part C (Iqra Afreen): POST /briefing - pre-trip fog briefing.
 *
 * TODO(C):
 * - Read the latest fog-risk segments and recent incidents (kohra-incidents).
 * - Ask Bedrock for ~5 sentences in Hindi or English: where the fog is, which stretches
 *   had incidents, best time to leave. Guardrails: never call a road safe/clear,
 *   never invent incidents; every claim maps to an id in `sources`.
 * - Polly audio of the text (audioUrl), cache in kohra-briefings.
 */
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import type { BriefingRequest, BriefingResponse } from "@kohra/shared";

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const req = JSON.parse(event.body ?? "{}") as Partial<BriefingRequest>;
  const placeholder: BriefingResponse = {
    text: `Briefing not implemented yet (dir ${req.dir ?? "?"}, lang ${req.lang ?? "?"}).`,
    segments: [],
    sources: [],
  };
  return { statusCode: 501, headers: { "content-type": "application/json" }, body: JSON.stringify(placeholder) };
}
