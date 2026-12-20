import * as fc from "fast-check";
import * as z from "zod";
import { requestSchemas, type EndpointSpec } from "@ownbase/protocol";

/**
 * Request bodies generated from an endpoint's zod schema (S2): ones it takes,
 * edge values at and just past each bound, and wrong ones. The walker reads
 * the schema through `z.toJSONSchema`, zod's public description of what it
 * accepts, rather than zod's internals. Refinements and transforms do not
 * show there, so a generated body is only a candidate: `schema.safeParse`
 * says whether the server should take it.
 */

interface JsonSchema {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
}

/** A value of the wrong kind, put where any field is expected. */
const wrong = fc.constantFrom<unknown>(null, 0, -1, "", true, [], {}, 1e308, "\u0000", "💥💥");

/** Longest string or list built whole; longer bounds are reached by the edge cases. */
const BUILT_MAX = 40;

export interface BodyOptions {
  /** Strings worth trying in any text field, such as real ids from the seed. */
  known?: readonly string[];
}

/** The schema an endpoint reads its JSON body with, or null for any other body. */
export function bodySchema(endpoint: EndpointSpec): z.ZodType | null {
  const body: unknown = endpoint.body;
  if (body instanceof z.ZodType) return body;
  if (typeof body !== "string") return null;
  const named: unknown = (requestSchemas as Record<string, unknown>)[body];
  return named instanceof z.ZodType ? named : null;
}

/** Valid, edge and wrong bodies for `schema`. */
export function bodies(schema: z.ZodType, options: BodyOptions = {}): fc.Arbitrary<unknown> {
  const json = describe(schema);
  return fc.oneof(
    { weight: 8, arbitrary: shaped(json, options) },
    { weight: 1, arbitrary: fc.jsonValue({ maxDepth: 2 }) },
    { weight: 1, arbitrary: wrong },
  );
}

/** A body `schema` takes, found among generated ones with a fixed seed. */
export async function validBody(schema: z.ZodType, options: BodyOptions = {}): Promise<unknown> {
  const candidates = await fc.sample(shaped(describe(schema), options, 0), {
    seed: 1,
    numRuns: 500,
  });
  const found = candidates.find((body) => schema.safeParse(body).success);
  if (found === undefined) throw new Error("no generated body passes this schema");
  return found;
}

const describe = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema;

/**
 * Anything that fits `s`, now and then replaced by a value of the wrong kind
 * (`wrongWeight` out of 20 + `wrongWeight`).
 */
function shaped(s: JsonSchema, options: BodyOptions, wrongWeight = 1): fc.Arbitrary<unknown> {
  const field = (inner: JsonSchema) =>
    wrongWeight === 0
      ? shaped(inner, options, 0)
      : fc.oneof(
          { weight: 20, arbitrary: shaped(inner, options, wrongWeight) },
          { weight: wrongWeight, arbitrary: wrong },
        );

  if (s.const !== undefined) return fc.constant(s.const);
  if (s.enum) return fc.constantFrom(...s.enum);
  const alternatives = s.anyOf ?? s.oneOf;
  if (alternatives) return fc.oneof(...alternatives.map(field));
  if (Array.isArray(s.type)) return fc.oneof(...s.type.map((type) => field({ ...s, type })));

  switch (s.type) {
    case "string":
      return text(s, options.known ?? []);
    case "integer":
    case "number":
      return numeric(s);
    case "boolean":
      return fc.boolean();
    case "null":
      return fc.constant(null);
    case "array": {
      const element = field(s.items ?? {});
      const min = s.minItems ?? 0;
      const max = s.maxItems ?? min + 5;
      const lists = [fc.array(element, { minLength: min, maxLength: Math.min(max, min + 5) })];
      if (max <= 100) lists.push(fc.array(element, { minLength: max + 1, maxLength: max + 1 }));
      return fc.oneof(...lists);
    }
    case "object": {
      const properties = s.properties ?? {};
      if (Object.keys(properties).length === 0 && typeof s.additionalProperties === "object") {
        return fc.dictionary(fc.string({ maxLength: 8 }), field(s.additionalProperties), {
          maxKeys: 3,
        });
      }
      const model = Object.fromEntries(
        Object.entries(properties).map(([key, inner]) => [key, field(inner)]),
      );
      const required = s.required ?? [];
      // Each optional key is there half the time; a body with many of them
      // rarely fits refinements that tie them together, so the bare one is
      // tried as often as the full one.
      return fc.oneof(
        fc.record(model, { requiredKeys: required }),
        fc.record(Object.fromEntries(required.map((key) => [key, model[key]!]))),
      );
    }
    default:
      // Unrepresentable in JSON Schema (a transform's output, `z.any()`).
      return fc.jsonValue({ maxDepth: 2 });
  }
}

function text(s: JsonSchema, known: readonly string[]): fc.Arbitrary<string> {
  const min = s.minLength ?? 0;
  const max = s.maxLength ?? 200;
  const options: fc.Arbitrary<string>[] = [
    fc.string({ minLength: min, maxLength: Math.min(max, BUILT_MAX) }),
    fc.string({ unit: "binary", minLength: min, maxLength: Math.min(max, BUILT_MAX) }),
    fc.constantFrom(
      "a".repeat(max),
      "a".repeat(max + 1),
      " ".repeat(Math.max(min, 1)),
      // Addresses for fields that want one; the test answers every name
      // lookup with a private address, so neither leaves this machine.
      "https://example.invalid/a",
      "http://127.0.0.1:9/x",
      "../../etc/passwd",
      "<script>x</script>",
    ),
  ];
  if (min > 0) options.push(fc.constant("a".repeat(min - 1)));
  // Email fields check their value with a refinement, which JSON Schema
  // does not show, so every text field tries an address now and then.
  options.push(fc.emailAddress());
  if (s.pattern) options.push(fc.stringMatching(new RegExp(s.pattern)));
  if (known.length > 0) options.push(fc.constantFrom(...known));
  return fc.oneof(...options);
}

function numeric(s: JsonSchema): fc.Arbitrary<number> {
  const min = s.minimum ?? (s.exclusiveMinimum === undefined ? -1e6 : s.exclusiveMinimum + 1);
  const max = s.maximum ?? (s.exclusiveMaximum === undefined ? 1e6 : s.exclusiveMaximum - 1);
  // fast-check's integers are 32-bit; wider bounds are reached by the edges.
  const low = Math.max(min, -(2 ** 31));
  const high = Math.min(max, 2 ** 31 - 1);
  const inRange =
    s.type === "integer"
      ? fc.integer({ min: Math.ceil(low), max: Math.floor(high) })
      : fc.double({ min: low, max: high, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    { weight: 3, arbitrary: inRange },
    {
      weight: 1,
      arbitrary: fc.constantFrom(
        min,
        max,
        min - 1,
        max + 1,
        0,
        -1,
        0.5,
        Number.MAX_SAFE_INTEGER + 2,
        // A time an hour from now, for fields that want one in the future.
        Date.now() + 3_600_000,
      ),
    },
  );
}
