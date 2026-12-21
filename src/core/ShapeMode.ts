import { createSchema } from "genson-js"
import type { JSONSchema } from "json-schema-typed"
import type { FileSystem } from "./FileSystem/types.js"
import { resolveOptions } from "./resolveOptions.js"
import { getRunScriptToolDefinition, type RunScriptToolDefinition } from "./runScriptToolDefinition.js"
import type { Sandbox } from "./Sandbox/Sandbox.js"
import type { SandboxError, SandboxInput } from "./Sandbox/types.js"
import { toFileSystemPath } from "./Sandbox/utils.js"
import type { ShapeModeOptions, ToolFile, ToolFileOutcome, ToolResultOutcome } from "./types.js"
import { getRatio, isObjectOrArray, tryParseJson } from "./utils.js"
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
 *    A tool can also return a file (an image, a PDF). Give it to `handleToolFile`: it's saved next to
 *    the other results, and the model gets its path, type and size.
 *
 *    const outcome = await shapeMode.handleToolFile(id, { data, mimeType })
 *
 * 3. Create a tool in your framework from `runScriptToolDefinition` (name, description, input schema),
 *    with `runScript` as its handler. That's how the model works on the data we kept aside.
 *
 *    const output = await shapeMode.runScript({ code })
 *
 * Inside a script, the model reads a stored result with `fs.readFile(path, "utf8")`.
 * It can read several of them, which lets it join or compare tool results in a single call,
 * and it can save what it computed in `/scratch` for a later script.
 *
 * Keep the same instance for the whole agent: `handleToolResult` stores the data
 * that `runScript` reads later, so both must share the same file system.
 */
export class ShapeMode {
  /**
   * How the script tool is presented to the model: name, description and input schema.
   * It's a definition, not a tool: adapters build the real one from it, with `runScript` as its handler.
   */
  public readonly runScriptToolDefinition: RunScriptToolDefinition

  private readonly sandbox: Sandbox
  private readonly threshold: number
  private readonly maxRatio: number
  private readonly estimateTokens: (text: string) => number
  private readonly fileSystem: FileSystem
  private readonly storeImages: boolean

  public constructor(options?: Partial<ShapeModeOptions>) {
    /**
     * Options are resolved once, here. Doing it on every call would create a new default file system
     * each time, and the data we saved would never be found again.
     */
    const { estimateTokens, fileSystem, maxRatio, sandbox, storeImages, threshold, toolName } = resolveOptions(options)

    this.estimateTokens = estimateTokens
    this.maxRatio = maxRatio
    this.sandbox = sandbox

    this.fileSystem = fileSystem
    this.storeImages = storeImages
    this.threshold = threshold
    this.runScriptToolDefinition = getRunScriptToolDefinition(toolName, fileSystem)
  }

  /**
   * Decides what the model should receive for a tool result: the result itself, or its schema
   * and an id to query it with. Whatever we decide, `content` is the text to give to the model.
   *
   * This never throws: a tool call that succeeded must not fail because of us.
   */
  public async handleToolResult(id: string, value: string): Promise<ToolResultOutcome> {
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
      const path = this.getResultPath(id)
      await this.fileSystem.writeFile(path, value)

      /**
       * The hint is how the model learns what to do next, so it names the tool
       * and shows the exact call that reads this result.
       */
      const content = JSON.stringify({
        schema,
        path,
        hint:
          "The response was large. It was saved as a JSON file, and here is a JSON schema representing its shape. " +
          `To work with the data, call ${this.runScriptToolDefinition.name} with a script that reads it with JSON.parse(await fs.readFile("${path}", "utf8")).`,
      })
      return { shaped: true, content, id, path, schema }
    } catch (error) {
      /**
       * Never make a successful tool call fail. We're returning the value as is,
       * along with the error so the caller can log it.
       */
      return { shaped: false, content: value, reason: "error", error }
    }
  }

  /**
   * Saves a file a tool returned (an image, a PDF, a CSV) and gives back what the model should receive
   * in its place: where the file is, what it is and how big it is. There's no schema for a file,
   * and no threshold either: its bytes are of no use in the model's context, a script is how they get read.
   *
   * This never throws: a tool call that succeeded must not fail because of us.
   */
  public async handleToolFile(id: string, file: ToolFile): Promise<ToolFileOutcome> {
    /**
     * A model that looks at images needs them in its context: a path is of no use to it.
     */
    if (!this.storeImages && file.mimeType?.startsWith("image/")) {
      return { stored: false, reason: "image" }
    }

    try {
      const path = this.getResultPath(id)
      await this.fileSystem.writeFile(path, file.data)

      const { mimeType } = file
      const size = file.data.byteLength
      const content = JSON.stringify({
        path,
        mimeType,
        size,
        hint:
          "The tool returned a file. It was saved, and this is where it is, its type and its size in bytes. " +
          `To work with it, call ${this.runScriptToolDefinition.name} with a script that reads it with ` +
          `await fs.readFile("${path}"), which gives a Buffer as in Node, or text with the "utf8" or "base64" encoding.`,
      })
      return { stored: true, content, id, path, size, mimeType }
    } catch (error) {
      return { stored: false, reason: "error", error }
    }
  }

  /**
   * Where a result is saved. The id comes from outside, a tool call id most of the time, so it gets
   * the same treatment as a path written by a script, and it has to stay inside the results directory.
   */
  private getResultPath(id: string): string {
    const { resultsDir } = this.fileSystem
    const path = toFileSystemPath(this.fileSystem, `${resultsDir}/${id}`)
    if (!path.startsWith(`${resultsDir}/`)) {
      throw new Error(`Invalid id: ${JSON.stringify(id)}. It must name a file inside ${resultsDir}.`)
    }
    return path
  }

  /**
   * Runs a script written by the model. The script reads what we stored through `fs`,
   * so a single script can combine several tool results.
   *
   * Resolves to the text to give to the model: the script's output, or what went wrong,
   * followed by what the script printed.
   */
  public async runScript(input: SandboxInput): Promise<string> {
    /**
     * We're not loading any data up front: we can't know which results the script needs.
     * The sandbox was built on the file system and reads them when the script asks.
     */
    const result = await this.sandbox.run({
      code: input.code,
    })

    /**
     * A failing script is not an exception for us: the model reads the message and the line,
     * fixes its code and tries again.
     */
    const output = result.ok ? result.result : describeFailure(result.error)

    /**
     * What the script printed goes back too, on success or not: it's how the model debugs its code.
     */
    const logs =
      result.logs.length === 0
        ? undefined
        : `Logs:\n${result.logs.map((log) => `[${log.level}] ${log.content}`).join("\n")}`

    /**
     * A script doesn't have to return anything. When it didn't print anything either, the model still
     * gets an answer: most of the time it forgot the `return`, so we're saying how to get a result.
     */
    if (output === undefined) {
      return logs ?? NO_OUTPUT
    }
    return logs === undefined ? output : `${output}\n\n${logs}`
  }
}

/**
 * What the model reads when its script ran fine but returned nothing and printed nothing.
 */
const NO_OUTPUT = "The script finished without returning a value. Use `return` to get a result back."

/**
 * One line for the model: what kind of failure, where in the script when we know it, and the message.
 */
function describeFailure(error: SandboxError): string {
  const where = error.line === undefined ? error.kind : `${error.kind}, line ${error.line}`
  return `Script failed (${where}): ${error.message}`
}
