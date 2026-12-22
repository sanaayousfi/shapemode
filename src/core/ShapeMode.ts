import { describeJson } from "./describeJson.js"
import { FeatureSet } from "./Features/FeatureSet.js"
import { AccessGate } from "./FileSystem/AccessGate.js"
import { parsePath } from "./FileSystem/paths.js"
import { ScopedFileSystem } from "./FileSystem/ScopedFileSystem.js"
import type { FileSystem } from "./FileSystem/types.js"
import { cutOutput, describeScriptResult, describeStoredFile, describeStoredResult } from "./replies.js"
import { resolveOptions } from "./resolveOptions.js"
import { getRunScriptToolDefinition, type RunScriptToolDefinition } from "./runScriptToolDefinition.js"
import type { Sandbox } from "./Sandbox/Sandbox.js"
import type { SandboxInput } from "./Sandbox/types.js"
import type { ResolvedOptions, ShapeModeOptions, ToolFile, ToolFileOutcome, ToolResultOutcome } from "./types.js"
/**
 * Shape mode cuts the token cost of an agent's tool calls.
 *
 * When a tool returns a large result, the whole thing usually lands in the model's context,
 * even if the model only needed a count. With shape mode, we keep the data aside and the model
 * receives a JSON schema of it instead. The model then writes a short script
 * against that schema, we run it in a sandbox on the real data, and only the output goes back to the model.
 *
 * Small results, plain text and anything a schema wouldn't help with are left untouched,
 * so a tool call never costs more than it did before.
 *
 * This class is the whole library and can be used with any framework. Note that adapters (like the LangChain middleware)
 * are also available. They are thin layers on top of it.
 *
 * To use it:
 *
 * 1. Create one instance for your agent.
 *    ```
 *    const shapeMode = new ShapeMode()
 *    ```
 * 2. Pass every tool result through `handleToolResult` and give `content` to the model.
 *    It's either the original result or its schema, `shaped` tells you which.
 *    ```
 *    const outcome = await shapeMode.handleToolResult(id, toolResultText)
 *    ```
 *    A tool can also return a file (an image, a PDF). Give it to `handleToolFile`: it's saved next to
 *    the other results, and the model gets its path, type and size.
 *    ```
 *    const outcome = await shapeMode.handleToolFile(id, { data, mimeType })
 *    ```
 * 3. Create a tool in your framework from `runScriptToolDefinition` (name, description, input schema),
 *    with `runScript` as its handler. That's how the model works on the data we kept aside.
 *    ```
 *    const output = await shapeMode.runScript({ code })
 *    ```
 * The model reads stored results with a subset of the standard fs node library.
 * It can read several of them, which lets it join or compare tool results in a single call,
 * and it can save what it computed in `/scratch` for a later script.
 *
 * `handleToolResult` stores the data that `runScript` reads later, so both must go through instances
 * that share a file system. To keep conversations apart on one file system, use `scope`:
 * `shapeMode.scope(conversationId)` is the same shape mode, working on the files of that conversation only.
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
  private readonly features: FeatureSet
  private readonly storeImages: boolean
  private readonly options: ResolvedOptions

  public constructor(options?: ShapeModeOptions) {
    // Options are resolved once, here. Doing it on every call would create a new default file system
    // each time, and the data we saved would never be found again.
    this.options = resolveOptions(options)
    const { estimateTokens, features, fileSystem, maxRatio, sandbox, storeImages, threshold, toolName } = this.options

    this.estimateTokens = estimateTokens
    this.maxRatio = maxRatio
    this.sandbox = sandbox

    this.fileSystem = fileSystem

    // The sandbox holds no file system: every script gets these features, built on the gate of ours,
    // so it always reads the files we saved.
    this.features = new FeatureSet(new AccessGate(fileSystem), features)
    this.runScriptToolDefinition = getRunScriptToolDefinition(toolName, fileSystem, this.features.list)
    this.storeImages = storeImages
    this.threshold = threshold
  }

  /**
   * The same shape mode for one scope (a conversation, a user, an agent run): same settings, same sandbox,
   * same features, and only the files of that scope. One instance can then serve many conversations
   * on one file system, without a script of one finding the files of another.
   *
   * The scope is the name of the directory its files are kept in, inside each directory of the file system.
   * It's cheap to build: it holds no data, the file system does.
   */
  public scope(scope: string): ShapeMode {
    return new ShapeMode({ ...this.options, fileSystem: new ScopedFileSystem(this.fileSystem, scope) })
  }

  /**
   * Decides what the model should receive for a tool result: the result itself, or its schema
   * and the path to read it at. When the result is stored, `content` is the text to give to the model
   * in its place. When it's not, the caller keeps the result as it is.
   *
   * This never throws: a tool call that succeeded must not fail because of us.
   */
  public async handleToolResult(id: string, value: string): Promise<ToolResultOutcome> {
    try {
      if (this.estimateTokens(value) <= this.threshold) {
        return { stored: false, reason: "below_threshold" }
      }

      const description = describeJson(value, this.maxRatio)
      if (!description.described) {
        return { stored: false, reason: description.reason }
      }

      // The data is saved first: the schema is of no use to the model if a script can't read what it describes.
      const { schema } = description
      const path = this.getResultPath(id)
      await this.fileSystem.writeFile(path, value)

      const content = describeStoredResult({ schema, path, toolName: this.runScriptToolDefinition.name })
      return { stored: true, content, id, path, schema }
    } catch (error) {
      return { stored: false, reason: "error", error }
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
    // A model that looks at images needs them in its context: a path is of no use to it.
    if (!this.storeImages && file.mimeType?.startsWith("image/")) {
      return { stored: false, reason: "image" }
    }

    try {
      const path = this.getResultPath(id)
      await this.fileSystem.writeFile(path, file.data)

      const { mimeType } = file
      const size = file.data.byteLength
      const content = describeStoredFile({ path, mimeType, size, toolName: this.runScriptToolDefinition.name })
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
    const path = parsePath(this.fileSystem, `${resultsDir}/${id}`)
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
   * followed by what the script printed. Above the threshold, only the start of it is given.
   */
  public async runScript(input: SandboxInput): Promise<string> {
    // We're not loading any data up front: we can't know which results the script needs.
    // The features read them from the file system when the script asks.
    const result = await this.sandbox.run({ code: input.code }, this.features)
    return this.capOutput(describeScriptResult(result))
  }

  /**
   * What a script sends back is held to the same threshold as a tool result. Without it, a script that
   * returns the whole result puts back in the context everything we kept out of it.
   * The model gets the start of the output, and is told how to get less.
   */
  private capOutput(text: string): string {
    const tokens = this.estimateTokens(text)
    if (tokens <= this.threshold) {
      return text
    }
    return cutOutput(text, { tokens, limit: this.threshold, writeDir: this.fileSystem.writeDir })
  }
}
