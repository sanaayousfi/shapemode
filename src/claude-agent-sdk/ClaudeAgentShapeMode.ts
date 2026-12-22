import {
  createSdkMcpServer,
  type HookCallbackMatcher,
  type HookInput,
  type HookJSONOutput,
  type McpSdkServerConfigWithInstance,
  type Options,
  type SdkMcpToolDefinition,
  tool,
} from "@anthropic-ai/claude-agent-sdk"
import type { SandboxInput } from "../core/Sandbox/types.js"
import { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions, ToolFile } from "../core/types.js"
import { type BlockFormat, type BlockText, shapeBlocks, shapeText } from "../providers/shapeBlocks.js"

/**
 * The name of the MCP server the script tool is in.
 */
const SERVER_NAME = "shapemode"

/**
 * How the agent names the tools of an MCP server: `mcp__<server>__<tool>`.
 */
const MCP_PREFIX = "mcp__"
const TOOL_PREFIX = `${MCP_PREFIX}${SERVER_NAME}__`

/**
 * One piece of the result of an MCP tool: a text, an image, a sound or a resource.
 */
type McpBlock = { type: string; [key: string]: unknown }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isBlockList(value: unknown): value is McpBlock[] {
  return Array.isArray(value) && value.every((block) => isObject(block) && typeof block.type === "string")
}

/**
 * The file a piece holds, in the formats of MCP: an `image` or an `audio` with its base64 text,
 * or a `resource` with its content, as base64 text (`blob`) or as plain text.
 *
 * A piece that only points to a resource has no content for us to save: it's left alone.
 */
function readMcpFile(block: McpBlock): ToolFile | undefined {
  if (block.type === "image" || block.type === "audio") {
    // An image whose format the tool didn't give is still an image: that's what `storeImages` goes by.
    const mimeType = typeof block.mimeType === "string" ? block.mimeType : `${block.type}/*`
    return typeof block.data === "string" ? { data: Buffer.from(block.data, "base64"), mimeType } : undefined
  }
  if (block.type !== "resource" || !isObject(block.resource)) {
    return undefined
  }
  const { blob, text, mimeType: given } = block.resource
  const mimeType = typeof given === "string" ? given : undefined
  if (typeof blob === "string") {
    return { data: Buffer.from(blob, "base64"), mimeType }
  }
  if (typeof text === "string") {
    return { data: new TextEncoder().encode(text), mimeType: mimeType ?? "text/plain" }
  }
  return undefined
}

const FORMAT: BlockFormat<McpBlock> = {
  readFile: readMcpFile,
  // The block keeps whatever else it was carrying, its annotations for instance.
  readText: (block: McpBlock): BlockText<McpBlock> | undefined =>
    block.type === "text" && typeof block.text === "string"
      ? { text: block.text, withText: (text: string): McpBlock => ({ ...block, text }) }
      : undefined,
  toText: (text: string): McpBlock => ({ type: "text", text }),
}

/**
 * Plugs shape mode into an agent built with the Claude Agent SDK. It does three things:
 * - it looks at what every MCP tool returns, with a hook, and swaps the large results for their schema,
 * - it saves the files a tool returns and swaps them for their path, type and size,
 * - it gives the agent one extra tool to run scripts against the data we kept aside, in an MCP server of its own.
 *
 * ```
 * const shapeMode = new ClaudeAgentShapeMode()
 *
 * for await (const message of query({
 *   prompt: "How many invoices are open?",
 *   options: shapeMode.options({ mcpServers: { billing } }),
 * })) {
 *   // ...
 * }
 * ```
 *
 * The tools you define with `tool()` and `createSdkMcpServer()` are MCP tools, like the ones of any MCP server
 * you connect: they're all covered. The built-in tools (Read, Bash, Grep...) are left alone: each has
 * a result of its own kind, and it's text most of the time.
 */
export class ClaudeAgentShapeMode {
  /**
   * The name of the script tool as the agent knows it: `mcp__shapemode__run_script`.
   */
  public readonly toolName: string

  /**
   * The script tool. It's already in `mcpServer`.
   */
  public readonly runScriptTool: SdkMcpToolDefinition<{
    code: ShapeMode["runScriptToolDefinition"]["schema"]["shape"]["code"]
  }>

  /**
   * The MCP server that holds the script tool, to pass in `mcpServers` under the name `shapemode`.
   */
  public readonly mcpServer: McpSdkServerConfigWithInstance

  /**
   * The hook that looks at what MCP tools return, to pass in `hooks.PostToolUse`.
   */
  public readonly hook: HookCallbackMatcher

  private readonly shapeMode: ShapeMode

  public constructor(options?: ShapeModeOptions | ShapeMode) {
    // What we tell the model in place of a result names the script tool: it has to be the name
    // the agent knows it by, with the prefix of our server.
    if (options instanceof ShapeMode) {
      this.shapeMode = options
    } else {
      const toolName = options?.toolName ?? new ShapeMode().runScriptToolDefinition.name
      this.shapeMode = new ShapeMode({ ...options, toolName: `${TOOL_PREFIX}${toolName}` })
    }

    const { name, description, schema } = this.shapeMode.runScriptToolDefinition
    const shortName = name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name
    this.toolName = `${TOOL_PREFIX}${shortName}`

    this.runScriptTool = tool(shortName, description, schema.shape, async (input: SandboxInput) => ({
      content: [{ type: "text" as const, text: await this.shapeMode.runScript(input) }],
    }))
    this.mcpServer = createSdkMcpServer({ name: SERVER_NAME, tools: [this.runScriptTool] })
    this.hook = {
      matcher: `${MCP_PREFIX}.*`,
      hooks: [async (input: HookInput): Promise<HookJSONOutput> => this.handlePostToolUse(input)],
    }
  }

  /**
   * The same adapter for one scope (a conversation, a user): same settings, and only the files of that scope.
   * See `ShapeMode.scope`.
   */
  public scope(scope: string): ClaudeAgentShapeMode {
    return new ClaudeAgentShapeMode(this.shapeMode.scope(scope))
  }

  /**
   * The options of `query` with shape mode in them: yours, plus our MCP server, our hook,
   * and the script tool among the tools the agent may call without asking.
   */
  public options(options?: Options): Options {
    return {
      ...options,
      mcpServers: { ...options?.mcpServers, [SERVER_NAME]: this.mcpServer },
      hooks: { ...options?.hooks, PostToolUse: [...(options?.hooks?.PostToolUse ?? []), this.hook] },
      allowedTools: [...(options?.allowedTools ?? []), this.toolName],
    }
  }

  /**
   * What the hook answers after a tool call: the result to give to the model in place of what
   * the tool returned, or nothing when it stays as it is.
   */
  private async handlePostToolUse(input: HookInput): Promise<HookJSONOutput> {
    // The output of a script is what the model asked for: it goes back as it is.
    if (
      input.hook_event_name !== "PostToolUse" ||
      !input.tool_name.startsWith(MCP_PREFIX) ||
      input.tool_name === this.toolName
    ) {
      return {}
    }
    const updatedToolOutput = await this.shapeOutput(input.tool_use_id, input.tool_response)
    return updatedToolOutput === undefined
      ? {}
      : { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput } }
  }

  /**
   * Passes what an MCP tool returned through shape mode. It reaches the hook as a text, as a list of pieces,
   * or as the whole result with the pieces in `content`: what takes its place has the same form.
   * A result that reports an error, and any other value, are left alone.
   */
  private async shapeOutput(id: string, output: unknown): Promise<unknown> {
    if (typeof output === "string") {
      return shapeText(this.shapeMode, id, output)
    }
    if (isBlockList(output)) {
      return shapeBlocks(this.shapeMode, id, output, FORMAT)
    }
    if (isObject(output) && isBlockList(output.content) && output.isError !== true) {
      const content = await shapeBlocks(this.shapeMode, id, output.content, FORMAT)
      return content === undefined ? undefined : { ...output, content }
    }
    return undefined
  }
}
