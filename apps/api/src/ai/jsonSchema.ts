import { z } from "zod";

/**
 * Zod schema to the JSON Schema Gemini accepts (`responseJsonSchema`, `parametersJsonSchema`).
 * The same Zod schema then validates what comes back, so the two cannot drift apart.
 */
export function toGeminiJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  delete json["$schema"]; // Gemini does not need it.
  return json;
}
