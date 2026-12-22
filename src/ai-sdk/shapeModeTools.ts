import { type Tool, type ToolSet, tool } from "ai"
import type { SandboxInput } from "../core/Sandbox/types.js"
import type { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions, ToolFile } from "../core/types.js"
import { toShapeMode } from "../providers/runScript.js"
import { type BlockFormat, type BlockText, shapeBlocks, shapeText } from "../providers/shapeBlocks.js"

/**
 * What the model receives for a tool result, in the AI SDK's own format.
 */
type ModelOutput = Awaited<ReturnType<NonNullable<Tool["toModelOutput"]>>>

/**
 * What `toModelOutput` is called with: the id of the tool call, its input and what the tool returned.
 */
type ModelOutputCall = Parameters<NonNullable<Tool["toModelOutput"]>>[0]

/**
 * One piece of a tool result that comes as a list.
 */
type ContentPart = Extract<ModelOutput, { type: "content" }>["value"][number]

/**
 * The type of a file as shape mode wants it. The AI SDK also takes the kind alone (`image`):
 * it's still an image, and that's what `storeImages` goes by.
 */
function toMimeType(mediaType: string): string {
  return mediaType.includes("/") ? mediaType : `${mediaType}/*`
}

/**
 * Bytes from the ways the AI SDK takes them: base64 text, or bytes in a typed array or a buffer.
 */
function toBytes(data: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof data === "string") {
    return Buffer.from(data, "base64")
  }
  return data instanceof Uint8Array ? data : new Uint8Array(data)
}

/**
 * The file a piece holds: a `file` with its bytes or its text, or the older `file-data` and `image-data`,
 * which hold base64 text.
 *
 * A piece that only points to a file (a URL, the id of a file kept by a provider) has no content
 * for us to save: it's left alone.
 */
function readFilePart(part: ContentPart): ToolFile | undefined {
  if (part.type === "file-data" || part.type === "image-data") {
    return { data: toBytes(part.data), mimeType: toMimeType(part.mediaType) }
  }
  if (part.type !== "file") {
    return undefined
  }
  const mimeType = toMimeType(part.mediaType)
  if (part.data.type === "data") {
    return { data: toBytes(part.data.data), mimeType }
  }
  if (part.data.type === "text") {
    return { data: new TextEncoder().encode(part.data.text), mimeType }
  }
  return undefined
}

const FORMAT: BlockFormat<ContentPart> = {
  readFile: readFilePart,
  // The part keeps whatever else it was carrying, its provider options for instance.
  readText: (part: ContentPart): BlockText<ContentPart> | undefined =>
    part.type === "text"
      ? { text: part.text, withText: (text: string): ContentPart => ({ ...part, text }) }
      : undefined,
  toText: (text: string): ContentPart => ({ type: "text", text }),
}

/**
 * What the AI SDK gives to the model when a tool doesn't say: a text as it is, anything else as JSON.
 */
function toDefaultOutput(output: unknown): ModelOutput {
  return typeof output === "string"
    ? { type: "text", value: output }
    : { type: "json", value: (output ?? null) as Extract<ModelOutput, { type: "json" }>["value"] }
}

/**
 * Passes what the model is about to receive through shape mode. A text and a JSON value are both a text
 * we can describe with a schema, and what takes their place is a text. An error, or a call the user
 * turned down, is left alone.
 */
async function shapeOutput(shapeMode: ShapeMode, id: string, output: ModelOutput): Promise<ModelOutput> {
  if (output.type === "text" || output.type === "json") {
    const text = output.type === "text" ? output.value : JSON.stringify(output.value)
    const shaped = await shapeText(shapeMode, id, text)
    return shaped === undefined ? output : { ...output, type: "text", value: shaped }
  }
  if (output.type === "content") {
    const shaped = await shapeBlocks(shapeMode, id, output.value, FORMAT)
    return shaped === undefined ? output : { ...output, value: shaped }
  }
  return output
}

/**
 * Plugs shape mode into the tools of the Vercel AI SDK. It gives back the same tools, where:
 * - what the model receives for a large result is its schema, and for a file its path, type and size,
 * - one more tool lets the model run scripts against the data we kept aside.
 *
 * ```
 * const result = await generateText({
 *   model,
 *   tools: shapeModeTools({ searchInvoices, listCustomers }),
 *   stopWhen: isStepCount(10),
 *   prompt: "How many invoices are open?",
 * })
 * ```
 *
 * This goes through `toModelOutput`, which decides what the model receives for a tool result. So your code
 * still gets what a tool returned, whole: in `toolResults`, in the stream and in the UI. A tool that has
 * its own `toModelOutput` keeps it: shape mode looks at what it gives.
 *
 * The AI SDK calls `toModelOutput` each time it builds messages for the model, with `convertToModelMessages`
 * as well: pass it the same tools, and a file system that lasts as long as the conversation.
 *
 * To keep conversations apart on one file system, give each its scope: `shapeModeTools(tools, shapeMode.scope(chatId))`.
 */
export function shapeModeTools<Tools extends ToolSet>(
  tools: Tools,
  options?: ShapeModeOptions | ShapeMode,
): Tools & ToolSet {
  const shapeMode = toShapeMode(options)
  const { name, description, schema } = shapeMode.runScriptToolDefinition

  const shaped: ToolSet = {}
  for (const [toolName, original] of Object.entries(tools)) {
    // A tool the provider runs never comes back to us: there's no result to look at.
    if (original.type === "provider" && original.isProviderExecuted) {
      shaped[toolName] = original
      continue
    }
    const { toModelOutput } = original
    shaped[toolName] = {
      ...original,
      toModelOutput: async (call: ModelOutputCall): Promise<ModelOutput> => {
        const output = toModelOutput === undefined ? toDefaultOutput(call.output) : await toModelOutput(call)
        return shapeOutput(shapeMode, call.toolCallId, output)
      },
    } as ToolSet[string]
  }

  // The output of a script is what the model asked for: this tool is not shaped.
  shaped[name] = tool({
    description,
    inputSchema: schema,
    execute: async (input: SandboxInput): Promise<string> => shapeMode.runScript(input),
  })

  return shaped as Tools & ToolSet
}
