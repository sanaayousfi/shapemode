import { randomUUID } from "node:crypto"
import { type FunctionTool, type Tool, tool } from "@openai/agents"
import type { SandboxInput } from "../core/Sandbox/types.js"
import type { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions, ToolFile } from "../core/types.js"
import { readDataUrl } from "../providers/fileBlocks.js"
import { toShapeMode } from "../providers/runScript.js"
import { type BlockFormat, type BlockText, shapeBlocks, shapeText } from "../providers/shapeBlocks.js"

/**
 * One piece of a tool result, in the format of the Agents SDK: a text, an image or a file.
 * A tool returns one of them, or a list.
 */
type OutputBlock = { type: "text" | "image" | "file"; [key: string]: unknown }

const BLOCK_TYPES = ["text", "image", "file"]

function isOutputBlock(value: unknown): value is OutputBlock {
  return typeof value === "object" && value !== null && BLOCK_TYPES.includes((value as { type?: string }).type ?? "")
}

/**
 * The file a piece holds. Its content comes as a `data:` URL, or as an object with the bytes
 * or their base64 text in `data`.
 *
 * A piece that only points to a file (a URL, the id of a file kept by OpenAI) has no content
 * for us to save: it's left alone.
 */
function readFileBlock(block: OutputBlock): ToolFile | undefined {
  if (block.type === "text") {
    return undefined
  }
  // An image whose format the tool didn't give is still an image: that's what `storeImages` goes by.
  const fallback = block.type === "image" ? "image/*" : undefined
  const content = block.type === "image" ? block.image : block.file

  if (typeof content === "string") {
    const file = readDataUrl(content)
    return file === undefined ? undefined : { data: file.data, mimeType: file.mimeType ?? fallback }
  }

  const { data, mediaType } = (content ?? {}) as { data?: unknown; mediaType?: unknown }
  const mimeType = typeof mediaType === "string" ? mediaType : fallback
  if (data instanceof Uint8Array) {
    return { data, mimeType }
  }
  if (typeof data === "string") {
    return { data: readDataUrl(data)?.data ?? Buffer.from(data, "base64"), mimeType }
  }
  return undefined
}

const FORMAT: BlockFormat<OutputBlock> = {
  readFile: readFileBlock,
  // The block keeps whatever else it was carrying, its provider data for instance.
  readText: (block: OutputBlock): BlockText<OutputBlock> | undefined =>
    block.type === "text" && typeof block.text === "string"
      ? { text: block.text, withText: (text: string): OutputBlock => ({ ...block, text }) }
      : undefined,
  toText: (text: string): OutputBlock => ({ type: "text", text }),
}

/**
 * Passes what a tool returned through shape mode, and gives back what the agent should get in its place.
 *
 * A tool returns a text, pieces in the format of the Agents SDK, or any other value, which the SDK
 * turns into JSON for the model: we're describing that JSON, and what takes its place is a text.
 */
async function shapeOutput(shapeMode: ShapeMode, id: string, output: unknown): Promise<unknown> {
  if (typeof output === "string") {
    return (await shapeText(shapeMode, id, output)) ?? output
  }
  if (isOutputBlock(output)) {
    const shaped = await shapeBlocks(shapeMode, id, [output], FORMAT)
    return shaped === undefined ? output : shaped[0]
  }
  if (Array.isArray(output) && output.length > 0 && output.every(isOutputBlock)) {
    return (await shapeBlocks(shapeMode, id, output, FORMAT)) ?? output
  }

  // A value JSON can't hold stays as it is: the SDK has its own way to show it to the model.
  let json: string | undefined
  try {
    json = JSON.stringify(output)
  } catch {
    json = undefined
  }
  return json === undefined ? output : ((await shapeText(shapeMode, id, json)) ?? output)
}

/**
 * Plugs shape mode into the tools of the OpenAI Agents SDK. It gives back the same tools, where:
 * - a function tool that returns a large result gives its schema instead, and a file its path, type and size,
 * - one more tool lets the model run scripts against the data we kept aside.
 *
 * ```
 * const agent = new Agent({
 *   name: "Billing",
 *   instructions,
 *   tools: shapeModeTools([searchInvoices, listCustomers]),
 * })
 * const result = await run(agent, "How many invoices are open?")
 * ```
 *
 * Only function tools are shaped: hosted tools run at OpenAI, and their results never come back to us.
 * A tool with an `outputSchema` is left alone too, since a schema in place of its result would not match it.
 * The tools of `mcpServers` are loaded by the agent itself: to shape them, load them and pass them here.
 *
 * To keep conversations apart on one file system, give each its scope: `shapeModeTools(tools, shapeMode.scope(id))`.
 */
export function shapeModeTools<Context = unknown>(
  tools: readonly Tool<Context>[],
  options?: ShapeModeOptions | ShapeMode,
): Tool<Context>[] {
  const shapeMode = toShapeMode(options)
  const { name, description, schema } = shapeMode.runScriptToolDefinition

  const shaped = tools.map((original): Tool<Context> => {
    if (original.type !== "function" || original.outputSchema !== undefined) {
      return original
    }
    const invoke = async (...call: Parameters<FunctionTool<Context>["invoke"]>): Promise<unknown> => {
      const output = await original.invoke(...call)
      // The result is saved under the id of the tool call it answers. A tool called outside a run has none.
      const [, , details] = call
      return shapeOutput(shapeMode, details?.toolCall?.callId ?? randomUUID(), output)
    }
    return { ...original, invoke }
  })

  // The output of a script is what the model asked for: this tool is not shaped.
  const runScriptTool = tool({
    name,
    description,
    parameters: schema,
    execute: async (input: SandboxInput): Promise<string> => shapeMode.runScript(input),
  })

  return [...shaped, runScriptTool as Tool<Context>]
}
