import { createSchema } from "genson-js"
import type { JSONSchema } from "json-schema-typed"

/**
 * What can be said about a JSON result in place of the result itself, or why nothing is worth saying.
 */
export type JsonDescription =
  { described: true; schema: JSONSchema } | { described: false; reason: "not_object_or_array" | "schema_too_large" }

/**
 * Describes a large JSON result by its shape: a JSON schema. This is where a description gets richer
 * (previews of long strings, counts, samples).
 *
 * A schema only helps for objects and arrays. Plain text, or a single JSON string or number,
 * would be described as `{"type":"string"}`: the model can't do anything with that.
 * And a schema is only worth it when it saves enough context: at most `maxRatio` of the size of the data.
 */
export function describeJson(text: string, maxRatio: number): JsonDescription {
  const data = tryParseJson(text)
  if (!isObjectOrArray(data)) {
    return { described: false, reason: "not_object_or_array" }
  }

  const schema: JSONSchema = createSchema(data)
  if (getRatio(JSON.stringify(schema), text) > maxRatio) {
    return { described: false, reason: "schema_too_large" }
  }
  return { described: true, schema }
}

/**
 * Parses JSON text. Returns `undefined` when the text is not JSON, which no JSON text can produce.
 */
export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * True for the values worth describing with a schema: objects and arrays.
 */
export function isObjectOrArray(value: unknown): value is object {
  return typeof value === "object" && value !== null
}

/**
 * The ratio we'll calculating here is the length of the schema over that of the original value.
 * The idea here is to measure how smaller the schema is than the original value in order to make sure we're
 * using a schema only when it makes an actual difference in context size.
 *
 * Note that we're not counting tokens here, since both values can be expressed in character length.
 */
export function getRatio(schemaText: string, valueText: string): number {
  if (valueText.length === 0) {
    return 0
  }

  return schemaText.length / valueText.length
}
