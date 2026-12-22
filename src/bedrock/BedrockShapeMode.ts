import type {
  ContentBlock,
  Tool,
  ToolInputSchema,
  ToolResultBlock,
  ToolResultContentBlock,
  ToolUseBlock,
} from "@aws-sdk/client-bedrock-runtime"
import type { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions, ToolFile } from "../core/types.js"
import { getRunScriptJsonSchema, runScriptFromInput, toShapeMode } from "../providers/runScript.js"
import { type BlockFormat, type BlockText, shapeBlocks } from "../providers/shapeBlocks.js"

/**
 * Bedrock names the format of a file with a short word. For most of them the type is `<kind>/<format>`:
 * these are the ones where it's not.
 */
const MIME_TYPES: Record<string, string> = {
  // Documents
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  html: "text/html",
  md: "text/markdown",
  pdf: "application/pdf",
  txt: "text/plain",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  // Videos
  flv: "video/x-flv",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  mpg: "video/mpeg",
  three_gp: "video/3gpp",
  wmv: "video/x-ms-wmv",
}

/**
 * The type of a file from its kind and Bedrock's format. An image whose format was not given
 * is still an image: that's what `storeImages` goes by.
 */
function toMimeType(kind: "image" | "video" | "document", format: string | undefined): string | undefined {
  if (format === undefined) {
    return kind === "image" ? "image/*" : undefined
  }
  return MIME_TYPES[format] ?? `${kind}/${format}`
}

/**
 * The file a piece holds, in the format of the Converse API: an `image`, a `video` or a `document`
 * whose source holds the bytes, or the text for a document.
 *
 * A piece that only points to a file (in S3) has no content for us to save: it's left alone.
 */
function readBedrockFile(block: ToolResultContentBlock): ToolFile | undefined {
  const kind = block.image ? "image" : block.video ? "video" : block.document ? "document" : undefined
  if (kind === undefined) {
    return undefined
  }
  const { format, source } = (block.image ?? block.video ?? block.document) as {
    format?: string
    source?: { bytes?: Uint8Array; text?: string }
  }
  if (source?.bytes instanceof Uint8Array) {
    return { data: source.bytes, mimeType: toMimeType(kind, format) }
  }
  if (typeof source?.text === "string") {
    return { data: new TextEncoder().encode(source.text), mimeType: toMimeType(kind, format) ?? "text/plain" }
  }
  return undefined
}

const FORMAT: BlockFormat<ToolResultContentBlock> = {
  readFile: readBedrockFile,
  // A tool answers with text, or with JSON as a value: both are a text we can describe with a schema.
  // What takes its place is always a text.
  readText: (block: ToolResultContentBlock): BlockText<ToolResultContentBlock> | undefined => {
    const text =
      typeof block.text === "string" ? block.text : block.json === undefined ? undefined : JSON.stringify(block.json)
    if (text === undefined) {
      return undefined
    }
    return { text, withText: (shaped: string): ToolResultContentBlock => ({ text: shaped }) }
  },
  toText: (text: string): ToolResultContentBlock => ({ text }),
}

/**
 * Plugs shape mode into a tool loop written with the Converse API of AWS Bedrock. It does three things:
 * - it gives you the script tool to pass in `toolConfig.tools`,
 * - it turns the result of a tool into the `toolResult` to send back, where a large result
 *   is swapped for its schema and a file for its path, type and size,
 * - it answers the calls to the script tool itself.
 *
 * ```
 * const shapeMode = new BedrockShapeMode()
 * const response = await client.send(
 *   new ConverseCommand({ modelId, messages, toolConfig: { tools: [...tools, shapeMode.tool] } }),
 * )
 *
 * const results = []
 * for (const block of response.output?.message?.content ?? []) {
 *   if (block.toolUse) {
 *     results.push(await shapeMode.handleToolUse(block.toolUse, (toolUse) => runMyTool(toolUse)))
 *   }
 * }
 * messages.push(response.output.message, { role: "user", content: results })
 * ```
 */
export class BedrockShapeMode {
  /**
   * The script tool, to pass in `toolConfig.tools` next to yours.
   */
  public readonly tool: Tool.ToolSpecMember

  private readonly shapeMode: ShapeMode
  private readonly toolName: string

  public constructor(options?: ShapeModeOptions | ShapeMode) {
    this.shapeMode = toShapeMode(options)
    const { name, description } = this.shapeMode.runScriptToolDefinition
    this.toolName = name
    const json = getRunScriptJsonSchema(this.shapeMode) as ToolInputSchema.JsonMember["json"]
    this.tool = { toolSpec: { name, description, inputSchema: { json } } }
  }

  /**
   * The same adapter for one scope (a conversation, a user): same settings, and only the files of that scope.
   * See `ShapeMode.scope`.
   */
  public scope(scope: string): BedrockShapeMode {
    return new BedrockShapeMode(this.shapeMode.scope(scope))
  }

  /**
   * Answers a tool call. A call to the script tool is run here. Any other is given to `run`, which runs
   * your tool and returns its result, a list of pieces (`text`, `json`, `image`, `document`...): it comes back
   * as the `toolResult` block to send to the model, passed through shape mode.
   *
   * When `run` throws, the error is yours to handle: nothing is caught here.
   */
  public async handleToolUse(
    toolUse: ToolUseBlock,
    run: (toolUse: ToolUseBlock) => ToolResultContentBlock[] | Promise<ToolResultContentBlock[]>,
  ): Promise<ContentBlock.ToolResultMember> {
    const { toolUseId } = toolUse
    if (toolUse.name === this.toolName) {
      // The output of a script is what the model asked for: it goes back as it is.
      const { text, isError } = await runScriptFromInput(this.shapeMode, toolUse.input)
      return { toolResult: { toolUseId, content: [{ text }], status: isError ? "error" : "success" } }
    }
    return { toolResult: await this.handleToolResult({ toolUseId, content: await run(toolUse), status: "success" }) }
  }

  /**
   * Passes a `toolResult` you built yourself through shape mode. It comes back as it is when there's
   * nothing to swap, and when it reports an error. The result of the script tool must not go through this.
   */
  public async handleToolResult(toolResult: ToolResultBlock): Promise<ToolResultBlock> {
    const { content, toolUseId: id } = toolResult
    if (toolResult.status === "error" || content === undefined || id === undefined) {
      return toolResult
    }
    const shaped = await shapeBlocks(this.shapeMode, id, content, FORMAT)
    return shaped === undefined ? toolResult : { ...toolResult, content: shaped }
  }
}
