import { type MessageContent, ToolMessage } from "@langchain/core/messages"
import { tool } from "@langchain/core/tools"
import { type AgentMiddleware, createMiddleware, type ToolCallHandler, type ToolCallRequest } from "langchain"
import { ShapeMode } from "../core/ShapeMode.js"
import type { RunScriptInput, ShapeModeOptions } from "../core/types.js"

/**
 * What a tool call gives back in LangChain: a tool message most of the time, or a graph command.
 */
type ToolCallResult = Awaited<ReturnType<ToolCallHandler>>

/**
 * The text of a tool result, and how to put a new text back in the same format.
 */
type TextContent = {
  text: string
  withText: (text: string) => MessageContent
}

/**
 * A tool can answer in two formats: one piece of text, or a list of pieces (text, images...).
 * MCP tools usually answer with a list, even when it only holds a single piece of text.
 *
 * We're handling the plain text and the single-text list. Anything else (several pieces,
 * an image) is left alone: there's no single text we could describe with a schema.
 */
function readTextContent(content: MessageContent): TextContent | undefined {
  if (typeof content === "string") {
    return { text: content, withText: (text: string): MessageContent => text }
  }

  const [block, ...others] = content
  if (block === undefined || others.length > 0 || block.type !== "text" || typeof block.text !== "string") {
    return undefined
  }

  /**
   * The model gets its answer in the format the tool used: a list stays a list,
   * and the block keeps whatever else it was carrying.
   */
  return { text: block.text, withText: (text: string): MessageContent => [{ ...block, text }] }
}

/**
 * Plugs shape mode into a LangChain agent. It does two things:
 * - it looks at every tool result and swaps the large ones for their schema,
 * - it gives the model one extra tool to run scripts against the data we kept aside.
 */
export function shapeModeMiddleware(options?: Partial<ShapeModeOptions>): AgentMiddleware {
  /**
   * One instance for the whole middleware: the results we store when a tool returns
   * must be the ones the script tool reads from later.
   */
  const shapeMode = new ShapeMode(options)

  /**
   * The definition (name, description, schema) comes from the core, so every framework adapter
   * presents the exact same tool to the model. We're turning it into a real tool by adding the handler.
   */
  const runScriptTool = tool(
    async (input: RunScriptInput): Promise<string> => shapeMode.runScript(input),
    shapeMode.runScriptToolDefinition,
  )

  const wrapToolCall = async (request: ToolCallRequest, handler: ToolCallHandler): Promise<ToolCallResult> => {
    // We're invoking the original tool no matter what
    const result = await handler(request)

    /**
     * The output of a script is what the model asked for. If we replaced it by a schema,
     * the model would have to run another script to read it, and so on forever.
     */
    if (request.toolCall.name === runScriptTool.name) {
      return result
    }

    // Make sure we're working with a successful tool message, other wise we skip.
    if (!ToolMessage.isInstance(result) || result.status !== "success") {
      return result
    }

    // Same if the result has no single text for us to look at.
    const textContent = readTextContent(result.content)
    if (textContent === undefined) {
      return result
    }

    /**
     * If the result stays as it is, we're handing back the very same message:
     * no need to build a copy when nothing changed.
     */
    const outcome = await shapeMode.handleToolResult(textContent.text)
    if (!outcome.shaped) {
      return result
    }

    /**
     * Otherwise we're building a new message with the schema as content.
     * Everything else is carried over, so the agent still knows which call this answers.
     */
    return new ToolMessage({
      content: textContent.withText(outcome.content),
      tool_call_id: result.tool_call_id,
      additional_kwargs: result.additional_kwargs,
      artifact: result.artifact,
      id: result.id,
      metadata: result.metadata,
      name: result.name,
      response_metadata: result.response_metadata,
      status: result.status,
    })
  }

  return createMiddleware({
    name: "ShapeModeMiddleware",
    tools: [runScriptTool],
    wrapToolCall,
  })
}
