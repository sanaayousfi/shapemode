import type { JSONSchema } from "json-schema-typed"
import { createSchema } from "genson-js"
import type { ShapeModeOptions } from "./types.js";

export function defaultEstimateTokens(text: string): number {
    return Math.ceil(text.length / 3);
}

export function parseJSON(input: string) {
    try {
        return JSON.parse(input)
    } catch {
        return input
    }
}

export function getRatio(schema: JSONSchema, value: string): number {
    const schemaLength = JSON.stringify(schema).length
    const valueLength = JSON.stringify(value).length

    if (valueLength === 0) {
        return 0
    }

    return schemaLength / valueLength
}

export async function toRefOrValue(
    result: string,
    options?: ShapeModeOptions
): Promise<{ type: "value"; value: string } | { type: "schema"; schema: JSONSchema }> {
    const {
        estimateTokens = defaultEstimateTokens,
        maxRatio = 0.5,
        threshold = 2000,
    } = options ?? {}
    const tokensEstimate = estimateTokens(result)

    if (tokensEstimate > threshold) {
        const schema = createSchema(parseJSON(result))

        if (getRatio(schema, result) <= maxRatio) {
            return { type: "schema", schema }
        }
    }

    return { type: "value", value: result }
}