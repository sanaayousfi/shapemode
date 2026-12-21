import { z } from "zod"

/**
 * The name the model sees. Users can change it via options, for instance if it clashes with one of their tools.
 */
export const DEFAULT_RUN_SCRIPT_TOOL_NAME = "run_script"

/**
 * The name of the function a script calls to read a stored result. It's written once here,
 * so the hint, the tool description and the sandboxes can never disagree on it.
 */
export const GET_DATA_FUNCTION_NAME = "get_data"

/**
 * How the script tool is presented to the model: its name, the description the model reads,
 * and the schema of its input. This is only the definition, there's no handler in it:
 * each framework adapter builds its own tool from it, with `ShapeMode.runScript` as the handler.
 */
export type RunScriptToolDefinition = {
  name: string
  description: string
  schema: z.ZodObject<{ code: z.ZodString }>
}

/**
 * Returns the definition of the script tool for a given name. The description is the only documentation
 * the model gets, so it explains the three things a script needs: it's async, it must return, and how to read data.
 */
export function getRunScriptToolDefinition(name: string): RunScriptToolDefinition {
  return {
    name,
    description:
      "Run JavaScript against stored tool results. " +
      "The code is the body of an async function and must `return` a JSON value. " +
      `\`await ${GET_DATA_FUNCTION_NAME}(id)\` returns a stored result, parsed, and can be called for several ids in one script.`,
    schema: z.object({
      code: z
        .string()
        .describe(
          `Async function body, e.g. \`const rows = await ${GET_DATA_FUNCTION_NAME}("<id>"); return rows.length\``,
        ),
    }),
  }
}
