import type OpenAI from "openai"
import type { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions } from "../core/types.js"
import { readOpenAIFile } from "../providers/fileBlocks.js"
import { getRunScriptJsonSchema, runScriptFromJson, toShapeMode } from "../providers/runScript.js"
import { type BlockFormat, type BlockText, shapeBlocks, shapeText } from "../providers/shapeBlocks.js"

type ChatTool = OpenAI.Chat.Completions.ChatCompletionFunctionTool
type ChatToolCall = OpenAI.Chat.Completions.ChatCompletionMessageToolCall
type ChatToolMessage = OpenAI.Chat.Completions.ChatCompletionToolMessageParam
type ChatContent = ChatToolMessage["content"]

type ResponsesTool = OpenAI.Responses.FunctionTool
type FunctionCall = Pick<OpenAI.Responses.ResponseFunctionToolCall, "call_id" | "name" | "arguments">
type FunctionCallOutput = OpenAI.Responses.ResponseInputItem.FunctionCallOutput
type FunctionOutput = FunctionCallOutput["output"]
type FunctionOutputItem = Exclude<FunctionOutput, string>[number]

/**
 * In the Responses API, a tool can answer with text, images and files.
 */
const RESPONSES_FORMAT: BlockFormat<FunctionOutputItem> = {
  readFile: readOpenAIFile,
  readText: (item: FunctionOutputItem): BlockText<FunctionOutputItem> | undefined =>
    item.type === "input_text"
      ? { text: item.text, withText: (text: string): FunctionOutputItem => ({ ...item, text }) }
      : undefined,
  toText: (text: string): FunctionOutputItem => ({ type: "input_text", text }),
}

/**
 * Plugs shape mode into a tool loop written with the OpenAI SDK, for Chat Completions and for the Responses API.
 * It does three things:
 * - it gives you the script tool to pass in `tools`,
 * - it turns the result of a tool into the message to send back, where a large result
 *   is swapped for its schema and a file for its path, type and size,
 * - it answers the calls to the script tool itself.
 *
 * With Chat Completions:
 * ```
 * const shapeMode = new OpenAIShapeMode()
 * const completion = await client.chat.completions.create({ model, messages, tools: [...tools, shapeMode.chatTool] })
 *
 * const [{ message }] = completion.choices
 * messages.push(message)
 * for (const toolCall of message.tool_calls ?? []) {
 *   messages.push(await shapeMode.handleToolCall(toolCall, (call) => runMyTool(call)))
 * }
 * ```
 *
 * With the Responses API:
 * ```
 * const response = await client.responses.create({ model, input, tools: [...tools, shapeMode.responsesTool] })
 *
 * input.push(...response.output)
 * for (const item of response.output) {
 *   if (item.type === "function_call") {
 *     input.push(await shapeMode.handleFunctionCall(item, (call) => runMyTool(call)))
 *   }
 * }
 * ```
 */
export class OpenAIShapeMode {
  /**
   * The script tool for Chat Completions, to pass in `tools` next to yours.
   */
  public readonly chatTool: ChatTool

  /**
   * The script tool for the Responses API, to pass in `tools` next to yours.
   */
  public readonly responsesTool: ResponsesTool

  private readonly shapeMode: ShapeMode

  public constructor(options?: ShapeModeOptions | ShapeMode) {
    this.shapeMode = toShapeMode(options)
    const { name, description } = this.shapeMode.runScriptToolDefinition
    const parameters = getRunScriptJsonSchema(this.shapeMode)
    this.chatTool = { type: "function", function: { name, description, parameters, strict: true } }
    this.responsesTool = { type: "function", name, description, parameters, strict: true }
  }

  /**
   * The same adapter for one scope (a conversation, a user): same settings, and only the files of that scope.
   * See `ShapeMode.scope`.
   */
  public scope(scope: string): OpenAIShapeMode {
    return new OpenAIShapeMode(this.shapeMode.scope(scope))
  }

  /**
   * Chat Completions. Answers a tool call. A call to the script tool is run here. Any other is given to `run`,
   * which runs your tool and returns its result, a text or a list of text parts: it comes back as the
   * `tool` message to send to the model, passed through shape mode.
   *
   * When `run` throws, the error is yours to handle: nothing is caught here.
   */
  public async handleToolCall<ToolCall extends ChatToolCall>(
    toolCall: ToolCall,
    run: (toolCall: ToolCall) => ChatContent | Promise<ChatContent>,
  ): Promise<ChatToolMessage> {
    if (toolCall.type === "function" && toolCall.function.name === this.chatTool.function.name) {
      // The output of a script is what the model asked for: it goes back as it is.
      const { text } = await runScriptFromJson(this.shapeMode, toolCall.function.arguments)
      return { role: "tool", tool_call_id: toolCall.id, content: text }
    }
    return this.handleToolMessage({ role: "tool", tool_call_id: toolCall.id, content: await run(toolCall) })
  }

  /**
   * Chat Completions. Passes a `tool` message you built yourself through shape mode. It comes back as it is
   * when there's nothing to swap. The result of the script tool must not go through this.
   */
  public async handleToolMessage(message: ChatToolMessage): Promise<ChatToolMessage> {
    const { content, tool_call_id: id } = message
    if (typeof content === "string") {
      const shaped = await shapeText(this.shapeMode, id, content)
      return shaped === undefined ? message : { ...message, content: shaped }
    }

    // A tool answers with text only here: there's no file to look for. A list that holds a single part
    // is handled like a plain text, and the part keeps whatever else it was carrying.
    const [part, ...others] = content
    if (part === undefined || others.length > 0) {
      return message
    }
    const shaped = await shapeText(this.shapeMode, id, part.text)
    return shaped === undefined ? message : { ...message, content: [{ ...part, text: shaped }] }
  }

  /**
   * Responses API. Answers a function call. A call to the script tool is run here. Any other is given to `run`,
   * which runs your tool and returns its result, a text or a list of items (text, images, files): it comes back
   * as the `function_call_output` to send to the model, passed through shape mode.
   *
   * When `run` throws, the error is yours to handle: nothing is caught here.
   */
  public async handleFunctionCall<Call extends FunctionCall>(
    call: Call,
    run: (call: Call) => FunctionOutput | Promise<FunctionOutput>,
  ): Promise<FunctionCallOutput> {
    if (call.name === this.responsesTool.name) {
      const { text } = await runScriptFromJson(this.shapeMode, call.arguments)
      return { type: "function_call_output", call_id: call.call_id, output: text }
    }
    return this.handleFunctionCallOutput({
      type: "function_call_output",
      call_id: call.call_id,
      output: await run(call),
    })
  }

  /**
   * Responses API. Passes a `function_call_output` you built yourself through shape mode. It comes back as it is
   * when there's nothing to swap, and when it has no `call_id`: that's the name its file would get.
   * The result of the script tool must not go through this.
   */
  public async handleFunctionCallOutput(item: FunctionCallOutput): Promise<FunctionCallOutput> {
    const { output, call_id: id } = item
    if (typeof id !== "string") {
      return item
    }
    const shaped =
      typeof output === "string"
        ? await shapeText(this.shapeMode, id, output)
        : await shapeBlocks(this.shapeMode, id, output, RESPONSES_FORMAT)
    return shaped === undefined ? item : { ...item, output: shaped }
  }
}
