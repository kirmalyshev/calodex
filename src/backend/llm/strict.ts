// OpenAI strict structured output needs every property in `required` and every object closed
// (calodex_app#4813). An optional field becomes `anyOf [T, null]`; the reply's null is turned back
// into an absent key before the schema parses it, so the stored shape never changes.

type Json = Record<string, unknown>;

/** The JSON Schema sent on the wire: every key required, optional ones nullable, no extra keys. */
export function strictSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictSchema);
  if (!node || typeof node !== "object") return node;
  const src = node as Json;
  const out: Json = {};
  // `default` stays out: zod emits it for `.catch`/`.default`, where it is a parse-side rescue
  // for OUR reader — on the wire it is a claim the model may emit the key, and some served
  // providers answer it differently (calodex#1212).
  for (const [k, v] of Object.entries(src)) if (k !== "default") out[k] = strictSchema(v);
  if (src.type === "object" && src.properties && typeof src.properties === "object") {
    const original = new Set((src.required as string[] | undefined) ?? []);
    const props: Json = {};
    for (const [key, prop] of Object.entries(out.properties as Json)) {
      props[key] = original.has(key) ? prop : { anyOf: [prop, { type: "null" }] };
    }
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

/**
 * Drops a null where the ORIGINAL schema has an optional key, so the reply parses as the
 * shape the engine stores. `schema` is the un-strict JSON Schema, not the wire one.
 */
export function absentNulls(value: unknown, schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return value;
  const s = pickBranch(schema as Json, value);
  if (Array.isArray(value)) return value.map((v) => absentNulls(v, s.items));
  if (!value || typeof value !== "object") return value;
  const required = new Set((s.required as string[] | undefined) ?? []);
  const props = (s.properties as Json | undefined) ?? {};
  const out: Json = {};
  for (const [k, v] of Object.entries(value as Json)) {
    if (v === null && !required.has(k)) continue;
    out[k] = absentNulls(v, props[k]);
  }
  return out;
}

// `anyOf [T, null]` (zod's spelling of nullable): descend into the branch that is not null.
function pickBranch(s: Json, value: unknown): Json {
  const branches = s.anyOf as Json[] | undefined;
  if (!branches) return s;
  const want = Array.isArray(value) ? "array" : value === null ? "null" : typeof value === "object" ? "object" : typeof value;
  return branches.find((b) => b.type === want) ?? s;
}
