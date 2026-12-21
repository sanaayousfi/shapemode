import { createSchema } from "genson-js"
import type { JSONSchema } from "json-schema-typed"
import { resolveOptions } from "./resolveOptions.js"
import {
  GET_DATA_FUNCTION_NAME,
  getRunScriptToolDefinition,
  type RunScriptToolDefinition,
} from "./runScriptToolDefinition.js"
import type { RunScriptInput, Sandbox, SandboxLimits, ShapeModeOptions, Store, ToolResultOutcome } from "./types.js"
import { getId, getRatio, isObjectOrArray, tryParseJson } from "./utils.js"

/**
 * Shape mode cuts the token cost of an agent's tool calls.
 *
 * When a tool returns a large JSON result, the whole thing usually lands in the model's context,
 * even if the model only needed a count. With shape mode, we keep the data aside and the model
 * receives a JSON schema of it instead, along with an id. The model then writes a short script
 * against that schema, we run it in a sandbox on the real data, and only the output goes back to the model.
 *
 * Small results, plain text and anything a schema wouldn't help with are left untouched,
 * so a tool call never costs more than it did before.
 *
 * This class is the whole library, with no framework in sight. Adapters (like the LangChain middleware)
 * are thin layers on top of it. It's used in three steps:
 *
 * 1. Create one instance for your agent. All options are optional.
 *
 *    const shapeMode = new ShapeMode({ sandbox, threshold: 2000 })
 *
 * 2. Pass every tool result through `handleToolResult` and give `content` to the model.
 *    It's either the original result or its schema, `shaped` tells you which.
 *
 *    const outcome = await shapeMode.handleToolResult(toolResultText)
 *
 * 3. Create a tool in your framework from `runScriptToolDefinition` (name, description, input schema),
 *    with `runScript` as its handler. That's how the model works on the data we kept aside.
 *
 *    const output = await shapeMode.runScript({ code })
 *
 * Inside a script, the model reads a stored result with `await get_data(id)`.
 * It can read several of them, which lets it join or compare tool results in a single call.
 *
 * Keep the same instance for the whole agent: `handleToolResult` stores the data
 * that `runScript` reads later, so both must share the same store.
 */
export class ShapeMode {
  /**
   * How the script tool is presented to the model: name, description and input schema.
   * It's a definition, not a tool: adapters build the real one from it, with `runScript` as its handler.
   */
  public readonly runScriptToolDefinition: RunScriptToolDefinition

  private readonly store: Store
  private readonly sandbox: Sandbox
  private readonly threshold: number
  private readonly maxRatio: number
  private readonly estimateTokens: (text: string) => number
  private readonly sandboxLimits: SandboxLimits

  public constructor(options?: Partial<ShapeModeOptions>) {
    /**
     * Options are resolved once, here. Doing it on every call would create a new default store
     * each time, and the data we saved would never be found again.
     */
    const { estimateTokens, maxRatio, sandbox, sandboxLimits, store, threshold, toolName } = resolveOptions(options)

    this.estimateTokens = estimateTokens
    this.maxRatio = maxRatio
    this.sandbox = sandbox
    this.sandboxLimits = sandboxLimits
    this.store = store
    this.threshold = threshold
    this.runScriptToolDefinition = getRunScriptToolDefinition(toolName)
  }

  /**
   * Decides what the model should receive for a tool result: the result itself, or its schema
   * and an id to query it with. Whatever we decide, `content` is the text to give to the model.
   *
   * This never throws: a tool call that succeeded must not fail because of us.
   */
  public async handleToolResult(value: string): Promise<ToolResultOutcome> {
    try {
      /**
       * If we have a small value, no need for shape mode. We're returning it as is.
       */
      if (this.estimateTokens(value) <= this.threshold) {
        return { shaped: false, content: value, reason: "below_threshold" }
      }

      /**
       * A schema only helps for objects and arrays. Plain text, or a single JSON string or number,
       * would be described as `{"type":"string"}`: the model can't do anything with that.
       */
      const data = tryParseJson(value)
      if (!isObjectOrArray(data)) {
        return { shaped: false, content: value, reason: "not_object_or_array" }
      }

      const schema: JSONSchema = createSchema(data)

      /**
       * Now we want to know if the generated schema is worth it: does it save enough context?
       */
      if (getRatio(JSON.stringify(schema), value) > this.maxRatio) {
        /**
         * If not -> return the value as is.
         */
        return { shaped: false, content: value, reason: "schema_too_large" }
      }

      /**
       * Otherwise, we'll return the schema, but first:
       * save the original value so we can use it later
       */
      const id = getId()
      await this.store.set(id, value)

      /**
       * The hint is how the model learns what to do next, so it names the tool
       * and shows the exact call that reads this result.
       */
      const content = JSON.stringify({
        schema,
        id,
        hint:
          "The response was large. Here is a JSON schema representing its shape. " +
          `To work with the data, call ${this.runScriptToolDefinition.name} with a script that reads it with ${GET_DATA_FUNCTION_NAME}("${id}").`,
      })
      return { shaped: true, content, id, schema }
    } catch (error) {
      /**
       * Never make a successful tool call fail. We're returning the value as is,
       * along with the error so the caller can log it.
       */
      return { shaped: false, content: value, reason: "error", error }
    }
  }

  /**
   * Runs a script written by the model. The script reads what we stored with `get_data(id)`,
   * so a single script can combine several tool results.
   *
   * Resolves to the text to give to the model: the script's output, or what went wrong.
   */
  public async runScript(input: RunScriptInput): Promise<string> {
    /**
     * We're not loading any data up front: we can't know which results the script needs.
     * The sandbox gets a getter instead and fetches them when the script asks.
     */
    const result = await this.sandbox.run({
      code: input.code,
      getData: (id: string): Promise<string> => this.getData(id),
      limits: this.sandboxLimits,
    })

    /**
     * A failing script is not an exception for us: the model reads the message,
     * fixes its code and tries again.
     */
    return result.ok ? result.json : `Script failed (${result.error.kind}): ${result.error.message}`
  }

  /**
   * What `get_data` calls behind the scenes. We're returning the JSON text as it was stored:
   * parsing it is the sandbox's job, on its side of the fence.
   */
  private async getData(id: string): Promise<string> {
    const json = await this.store.get(id)

    /**
     * The model may have mistyped the id, or the data is gone. This message ends up
     * in front of the model, so it says how to recover.
     */
    if (json === undefined) {
      throw new Error(`No stored result with id "${id}". It may have expired: call the original tool again.`)
    }
    return json
  }
}
