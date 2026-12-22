import type Anthropic from "@anthropic-ai/sdk"
import type { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions } from "../core/types.js"
import { readAnthropicFile } from "../providers/fileBlocks.js"
import { getRunScriptJsonSchema, runScriptFromInput, toShapeMode } from "../providers/runScript.js"
import { type BlockFormat, type BlockText, shapeBlocks, shapeText } from "../providers/shapeBlocks.js"

type Tool = Anthropic.Messages.Tool
type ToolResult = Anthropic.Messages.ToolResultBlockParam

/**
 * What a tool gives back: a text or a list of pieces, as Anthropic takes it in a `tool_result`.
 */
type ToolResultContent = ToolResult["content"]

/**
 * One piece of a tool result that comes as a list.
 */
type ContentBlock = Exclude<ToolResultContent, string | undefined>[number]

/**
 * A tool call written by the model. Only these fields are read, so a block from a response,
 * from the beta API or from your own history all do.
 */
type ToolUse = Pick<Anthropic.Messages.ToolUseBlock, "id" | "name" | "input">

const FORMAT: BlockFormat<ContentBlock> = {
  readFile: readAnthropicFile,
  // The block keeps whatever else it was carrying, its cache control for instance.
  readText: (block: ContentBlock): BlockText<ContentBlock> | undefined =>
    block.type === "text"
      ? { text: block.text, withText: (text: string): ContentBlock => ({ ...block, text }) }
      : undefined,
  toText: (text: string): ContentBlock => ({ type: "text", text }),
}

/**
 * Plugs shape mode into a tool loop written with the Anthropic SDK. It does three things:
 * - it gives you the script tool to pass in `tools`,
 * - it turns the result of a tool into the `tool_result` to send back, where a large result
 *   is swapped for its schema and a file for its path, type and size,
 * - it answers the calls to the script tool itself.
 *
 * ```
 * const shapeMode = new AnthropicShapeMode()
 * const response = await client.messages.create({ model, max_tokens, messages, tools: [...tools, shapeMode.tool] })
 *
 * const results = []
 * for (const block of response.content) {
 *   if (block.type === "tool_use") {
 *     results.push(await shapeMode.handleToolUse(block, (toolUse) => runMyTool(toolUse.name, toolUse.input)))
 *   }
 * }
 * messages.push({ role: "assistant", content: response.content }, { role: "user", content: results })
 * ```
 */
export class AnthropicShapeMode {
  /**
   * The script tool, to pass in `tools` next to yours.
   */
  public readonly tool: Tool

  private readonly shapeMode: ShapeMode

  public constructor(options?: ShapeModeOptions | ShapeMode) {
    this.shapeMode = toShapeMode(options)
    const { name, description } = this.shapeMode.runScriptToolDefinition
    this.tool = { name, description, input_schema: getRunScriptJsonSchema(this.shapeMode) }
  }

  /**
   * The same adapter for one scope (a conversation, a user): same settings, and only the files of that scope.
   * See `ShapeMode.scope`.
   */
  public scope(scope: string): AnthropicShapeMode {
    return new AnthropicShapeMode(this.shapeMode.scope(scope))
  }

  /**
   * Answers a tool call. A call to the script tool is run here. Any other is given to `run`, which runs
   * your tool and returns its result, a text or a list of pieces: it comes back as the `tool_result`
   * to send to the model, passed through shape mode.
   *
   * When `run` throws, the error is yours to handle: nothing is caught here.
   */
  public async handleToolUse<ToolUseBlock extends ToolUse>(
    toolUse: ToolUseBlock,
    run: (toolUse: ToolUseBlock) => ToolResultContent | Promise<ToolResultContent>,
  ): Promise<ToolResult> {
    if (toolUse.name === this.tool.name) {
      // The output of a script is what the model asked for: it goes back as it is.
      const { text, isError } = await runScriptFromInput(this.shapeMode, toolUse.input)
      return { type: "tool_result", tool_use_id: toolUse.id, content: text, ...(isError && { is_error: true }) }
    }
    return this.handleToolResult({ type: "tool_result", tool_use_id: toolUse.id, content: await run(toolUse) })
  }

  /**
   * Passes a `tool_result` you built yourself through shape mode. It comes back as it is when there's
   * nothing to swap, and when it reports an error. The result of the script tool must not go through this.
   */
  public async handleToolResult(result: ToolResult): Promise<ToolResult> {
    const { content, tool_use_id: id } = result
    if (result.is_error || content === undefined) {
      return result
    }
    const shaped =
      typeof content === "string"
        ? await shapeText(this.shapeMode, id, content)
        : await shapeBlocks(this.shapeMode, id, content, FORMAT)
    return shaped === undefined ? result : { ...result, content: shaped }
  }
}
