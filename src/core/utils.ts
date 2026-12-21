import { randomUUID } from "node:crypto"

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
 * Ids end up in the model's context and come back in its scripts. A UUID is long,
 * but it can't be guessed and it never collides.
 */
export function getId(): string {
  return randomUUID()
}

/**
 * Basic token counter. This is not a serious implementation but does the job for our use case.
 * Users can provide more accurate counters via options.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3)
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
