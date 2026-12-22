// The strict schema and the provider pin follow the MODEL, not a second flag (calodex_app#4813):
// switching the photo model is one env change, EAIT__BACKEND__LLM_MODEL, and the request each model
// gets is decided here. Boots the real config for both kinds of model and reads the request back.

import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { loadConfig } from "../config.ts";
import { openRouterPorts } from "./openrouter.ts";
import { MealAnalysisSchema } from "./prompt.ts";

const ENV = ["EAIT__BACKEND__DATABASE_URL", "EAIT__BACKEND__LLM_API_KEY", "EAIT__BACKEND__LLM_MODEL", "EAIT__BACKEND__LLM_PROVIDER_ORDER", "EAIT__BACKEND__LLM_PROVIDER_SORT", "EAIT__BACKEND__LLM_CHAT_MODEL"];

/** The config a server with this model would boot with, read through the real `loadConfig`. */
function bootWith(model: string) {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  try {
    process.env.EAIT__BACKEND__DATABASE_URL = "postgres://eait_app@127.0.0.1:1/eait";
    process.env.EAIT__BACKEND__LLM_API_KEY = "test-key-not-a-secret";
    process.env.EAIT__BACKEND__LLM_MODEL = model;
    delete process.env.EAIT__BACKEND__LLM_PROVIDER_ORDER;
    delete process.env.EAIT__BACKEND__LLM_PROVIDER_SORT;
    return loadConfig();
  } finally {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

/** One photo call through the real transport, recording the body it sends. */
async function photoBodyFor(model: string): Promise<Record<string, unknown>> {
  const c = bootWith(model);
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    const content = JSON.stringify({
      isFood: true, items: [{ name: "Egg", name_en: "egg", grams: 60, kcal: 90, protein_g: 7, carbs_g: 0, fat_g: 6, kcal_per_100g: 150 }],
      kcal: 90, protein_g: 7, carbs_g: 0, fat_g: 6, satfat_g: 2, fiber_g: 0, sugar_g: 0, sodium_mg: 100, confidence: "high", notes: "",
    });
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const llm = openRouterPorts({
    apiKey: c.llmApiKey, model: c.llmModel, chatModel: c.llmChatModel, reasoningEffort: c.llmReasoningEffort,
    providerOrder: c.llmProviderOrder.split(",").map((s) => s.trim()).filter((s) => s.length > 0),
    providerSort: c.llmProviderSort, baseUrl: "https://example.invalid/v1/chat/completions", timeoutMs: 5000, maxTokens: 4321, fetchImpl,
  });
  await llm.analyzePhoto({
    images: [new Uint8Array([0xff, 0xd8, 0xff, 0xe0])],
    profile: { user_id: "u1", lang: "en", goal: "lose", sex: "male", birth_year: 1990, height_cm: 183, weight_kg: 93, target_weight_kg: 88, activity: "some", pace: "steady", country: "de", restrictions: [], medical_limitations: null, food_allergies: null, product_limitations: null, onboarded_at: "2026-01-01T00:00:00.000Z" },
    targets: { kcal: 2393, protein_g: 141, fat_g: 80, carbs_g: 250 },
  } as never);
  return bodies[0]!;
}

describe("the request follows the model (calodex_app#4813)", () => {
  test("an OpenAI model gets the strict schema and an openai provider pin", async () => {
    const body = await photoBodyFor("openai/gpt-6.2-sol");
    expect(body.provider).toEqual({ order: ["openai"], allow_fallbacks: false, sort: "throughput" });
    const schema = (body.response_format as { json_schema: { schema: { required: string[] } } }).response_format?.json_schema.schema
      ?? (body.response_format as { json_schema: { schema: { required: string[] } } }).json_schema.schema;
    expect(schema.required).toContain("scale");
  });

  test("qwen keeps today's schema byte for byte and the deepinfra pin", async () => {
    const body = await photoBodyFor("qwen/qwen3-vl-235b-a22b-instruct");
    expect(body.provider).toEqual({ order: ["deepinfra"], allow_fallbacks: false, sort: "throughput" });
    const sent = (body.response_format as { json_schema: { schema: unknown } }).json_schema.schema;
    expect(JSON.stringify(sent)).toBe(JSON.stringify(z.toJSONSchema(MealAnalysisSchema, { io: "output" })));
  });
});
