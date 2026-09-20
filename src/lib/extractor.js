import "server-only";
import OpenAI from "openai";
import { requireEnv } from "./config";
import { extractionJsonSchema, extractionResultSchema } from "./extraction-schema";
import { EXTRACTION_PROMPT } from "./prompt";

export async function extractProductionPdf(buffer, filename) {
  const client = new OpenAI({ apiKey: requireEnv("OPENAI_API_KEY") });
  const response = await client.responses.create({
    model: process.env.OPENAI_MODEL || "gpt-6-astra",
    store: false,
    max_output_tokens: 16000,
    instructions: EXTRACTION_PROMPT,
    input: [{ role: "user", content: [{
      type: "input_file",
      filename: filename || "production-register.pdf",
      file_data: `data:application/pdf;base64,${buffer.toString("base64")}`,
    }] }],
    text: { format: { type: "json_schema", name: "production_register", strict: true, schema: extractionJsonSchema } },
  });
  if (response.status !== "completed") throw new Error(`OpenAI extraction ended with status ${response.status}.`);
  if (!response.output_text) throw new Error("OpenAI returned no extraction text.");
  let parsed;
  try { parsed = JSON.parse(response.output_text); } catch { throw new Error("OpenAI returned invalid extraction JSON."); }
  return extractionResultSchema.parse(parsed);
}
