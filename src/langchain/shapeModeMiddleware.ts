import { type MessageContent, ToolMessage } from "@langchain/core/messages"
import type { RunnableConfig } from "@langchain/core/runnables"
import { tool } from "@langchain/core/tools"
import { type AgentMiddleware, createMiddleware, type ToolCallHandler, type ToolCallRequest } from "langchain"
import type { SandboxInput } from "../core/Sandbox/types.js"
import { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions, ToolFile } from "../core/types.js"
import { readAnthropicFile, readOpenAIFile } from "../providers/fileBlocks.js"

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
 * We're handling the plain text and the single-text list. Several pieces of text are left alone:
 * there's no single text we could describe with a schema. Files are handled apart, see `readFileBlock`.
 */
function readTextContent(content: MessageContent): TextContent | undefined {
  if (typeof content === "string") {
    return { text: content, withText: (text: string): MessageContent => text }
  }

  const [block, ...others] = content
  if (block === undefined || others.length > 0 || block.type !== "text" || typeof block.text !== "string") {
    return undefined
  }

  // The model gets its answer in the format the tool used: a list stays a list,
  // and the block keeps whatever else it was carrying.
  return { text: block.text, withText: (text: string): MessageContent => [{ ...block, text }] }
}

/**
 * One piece of a tool result that comes as a list.
 */
type ContentBlock = Exclude<MessageContent, string>[number]

/**
 * The kinds of pieces that hold a file, in LangChain's own formats.
 */
const FILE_BLOCK_TYPES = ["image", "audio", "video", "file", "text-plain"]

/**
 * The file a piece holds, if it holds one, in LangChain's own formats. There are two, an older one
 * (`mime_type`, base64 text) and a newer one (`mimeType`, base64 text or bytes): we're reading both.
 * A file can also be given as plain text.
 *
 * A piece that only points to a file (a URL, the id of a file kept by a provider) has no content
 * for us to save: it's left alone.
 */
function readLangChainFile(block: ContentBlock): ToolFile | undefined {
  const { type, data, text, mimeType: newName, mime_type: oldName } = block as Record<string, unknown>
  if (typeof type !== "string" || !FILE_BLOCK_TYPES.includes(type)) {
    return undefined
  }

  // An image whose format the tool didn't give is still an image: that's what `storeImages` goes by.
  const given = newName ?? oldName
  const mimeType = typeof given === "string" ? given : type === "image" ? "image/*" : undefined
  if (data instanceof Uint8Array) {
    return { data, mimeType }
  }
  if (typeof data === "string") {
    return { data: Buffer.from(data, "base64"), mimeType }
  }
  if (typeof text === "string" && (type === "file" || type === "text-plain")) {
    return { data: new TextEncoder().encode(text), mimeType: mimeType ?? "text/plain" }
  }
  return undefined
}

/**
 * The file a piece holds, whatever the format. LangChain doesn't convert what a tool returns:
 * a tool written for one provider answers in that provider's format, and the piece reaches us as it is.
 * So we're trying LangChain's formats first, then the providers'.
 */
function readFileBlock(block: ContentBlock): ToolFile | undefined {
  return readLangChainFile(block) ?? readAnthropicFile(block) ?? readOpenAIFile(block)
}

/**
 * The same tool message with another content. Everything else is carried over,
 * so the agent still knows which call this answers.
 */
function withContent(message: ToolMessage, content: MessageContent): ToolMessage {
  return new ToolMessage({
    content,
    tool_call_id: message.tool_call_id,
    additional_kwargs: message.additional_kwargs,
    artifact: message.artifact,
    id: message.id,
    metadata: message.metadata,
    name: message.name,
    response_metadata: message.response_metadata,
    status: message.status,
  })
}

/**
 * The scope a thread keeps its files in, which is the name of a directory. A thread id can be any text:
 * an id made of lowercase letters, digits, `-` and `_` is kept as it is, any other is written
 * in hexadecimal, so two ids never share a directory, on any disk. Calls that belong to no thread share one.
 */
function toScope(threadId: unknown): string {
  if (typeof threadId !== "string") {
    return "no-thread"
  }
  return /^[a-z0-9_-]+$/.test(threadId) ? `thread-${threadId}` : `thread.${Buffer.from(threadId).toString("hex")}`
}

/**
 * Plugs shape mode into a LangChain agent. It does three things:
 * - it looks at every tool result and swaps the large ones for their schema,
 * - it saves the files a tool returns and swaps them for their path, type and size,
 * - it gives the model one extra tool to run scripts against the data we kept aside.
 */
export function shapeModeMiddleware(options?: ShapeModeOptions): AgentMiddleware {
  // One shape mode for the whole middleware. An agent serves many conversations, and a script can
  // list and read every file it's given: each thread works in its own scope, so a script only finds
  // the files of its own conversation. Calls that belong to no thread share a scope of their own.
  //
  // The results we store when a tool returns must be the ones the script tool reads from later,
  // so both go through `scoped`.
  const shapeMode = new ShapeMode(options)
  const scoped = (threadId: unknown): ShapeMode => shapeMode.scope(toScope(threadId))
  const { runScriptToolDefinition } = shapeMode

  // The definition (name, description, schema) comes from the core, so every framework adapter
  // presents the exact same tool to the model. We're turning it into a real tool by adding the handler.
  const runScriptTool = tool(
    async (input: SandboxInput, config?: RunnableConfig): Promise<string> =>
      scoped(config?.configurable?.thread_id).runScript(input),
    runScriptToolDefinition,
  )

  const wrapToolCall = async (request: ToolCallRequest, handler: ToolCallHandler): Promise<ToolCallResult> => {
    // We're invoking the original tool no matter what
    const result = await handler(request)

    // The output of a script is what the model asked for. If we replaced it by a schema,
    // the model would have to run another script to read it, and so on forever.
    if (request.toolCall.name === runScriptTool.name) {
      return result
    }

    // Make sure we're working with a successful tool message, otherwise we skip. A tool that builds
    // its own message usually leaves the status out: only an error is one.
    if (!ToolMessage.isInstance(result) || result.status === "error") {
      return result
    }
    const scopedShapeMode = scoped(request.runtime?.configurable?.thread_id)

    // Files first. Each one is saved and replaced, where it was, by a piece of text that describes it.
    // The other pieces stay as they are. A single file is saved under the id of the tool call,
    // several under `<id>/1`, `<id>/2`... in the order the tool gave them.
    const blocks = typeof result.content === "string" ? [] : result.content
    const files = blocks.map(readFileBlock)
    const count = files.filter((file) => file !== undefined).length
    if (count > 0) {
      const content: ContentBlock[] = []
      let position = 0
      let stored = 0
      for (const [index, block] of blocks.entries()) {
        const file = files[index]
        if (file === undefined) {
          content.push(block)
          continue
        }
        position++
        const id = count === 1 ? result.tool_call_id : `${result.tool_call_id}/${position}`
        const outcome = await scopedShapeMode.handleToolFile(id, file)

        // A file we didn't save stays in the result: the model still gets what the tool returned.
        // That's the case of an image when images are left alone, and of a file we couldn't write.
        if (!outcome.stored) {
          content.push(block)
          continue
        }
        stored++
        content.push({ type: "text", text: outcome.content })
      }
      return stored === 0 ? result : withContent(result, content)
    }

    // Same if the result has no single text for us to look at.
    const textContent = readTextContent(result.content)
    if (textContent === undefined) {
      return result
    }

    // If the result stays as it is, we're handing back the very same message:
    // no need to build a copy when nothing changed.
    //
    // The result is saved under the id of the tool call it answers: it's unique in a conversation,
    // and the model already knows it.
    const outcome = await scopedShapeMode.handleToolResult(result.tool_call_id, textContent.text)
    if (!outcome.stored) {
      return result
    }

    return withContent(result, textContent.withText(outcome.content))
  }

  return createMiddleware({
    name: "ShapeModeMiddleware",
    tools: [runScriptTool],
    wrapToolCall,
  })
}
