import { z } from "zod"
import { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions } from "../core/types.js"

/**
 * What the adapters written for a provider's SDK share: these SDKs take the input of a tool
 * as a JSON schema, and hand back what the model wrote without checking it.
 */

/**
 * An adapter is built from options, like the core, or from a shape mode that already exists:
 * that's how two adapters, or an adapter and your own code, work on the same files.
 */
export function toShapeMode(source: ShapeModeOptions | ShapeMode | undefined): ShapeMode {
  return source instanceof ShapeMode ? source : new ShapeMode(source)
}

/**
 * A JSON schema of an object, as the providers take it for the input of a tool.
 */
export type ObjectJsonSchema = { type: "object"; [key: string]: unknown }

/**
 * The input of the script tool as a JSON schema. The `$schema` key is left out:
 * it says which draft this is, and not every provider accepts it.
 */
export function getRunScriptJsonSchema(shapeMode: ShapeMode): ObjectJsonSchema {
  const { $schema: _, ...schema } = z.toJSONSchema(shapeMode.runScriptToolDefinition.schema)
  return schema as ObjectJsonSchema
}

/**
 * What the script tool answers: the text for the model, and whether the call itself was wrong.
 * A script that fails is not an error here: the text says what went wrong, and the model fixes its code.
 */
export type RunScriptReply = { text: string; isError: boolean }

/**
 * Runs the script tool on the input the model wrote. The input was not checked by anyone:
 * when it's not `{ code }`, the model is told so and can call again.
 */
export async function runScriptFromInput(shapeMode: ShapeMode, input: unknown): Promise<RunScriptReply> {
  const parsed = shapeMode.runScriptToolDefinition.schema.safeParse(input)
  if (!parsed.success) {
    return {
      text: 'Invalid input. Expected a JSON object with the script in "code": {"code": "return 1"}.',
      isError: true,
    }
  }
  return { text: await shapeMode.runScript(parsed.data), isError: false }
}

/**
 * Same, when the input comes as JSON text. Text that is not JSON is an invalid input like any other.
 */
export async function runScriptFromJson(shapeMode: ShapeMode, json: string): Promise<RunScriptReply> {
  let input: unknown
  try {
    input = JSON.parse(json)
  } catch {
    input = undefined
  }
  return runScriptFromInput(shapeMode, input)
}
