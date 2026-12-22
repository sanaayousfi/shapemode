import type { HookCallbackMatcher, HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import { ClaudeAgentShapeMode } from "../../src/claude-agent-sdk/ClaudeAgentShapeMode.js"
import * as entry from "../../src/claude-agent-sdk/index.js"
import { ShapeMode } from "../../src/core/ShapeMode.js"
import { FakeSandbox, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

const PNG = "AQID"

/** Runs the hook as the agent does after the call `call_1` to `toolName`, and gives what it answers. */
async function runHook(
  shapeMode: ClaudeAgentShapeMode,
  toolResponse: unknown,
  toolName: string = "mcp__billing__search",
  event: string = "PostToolUse",
): Promise<HookJSONOutput> {
  const input = {
    hook_event_name: event,
    session_id: "session_1",
    transcript_path: "/tmp/transcript",
    cwd: "/tmp",
    tool_name: toolName,
    tool_input: {},
    tool_response: toolResponse,
    tool_use_id: "call_1",
  } as unknown as HookInput
  const [callback] = shapeMode.hook.hooks
  if (!callback) {
    throw new Error("The adapter has no hook")
  }
  return callback(input, "call_1", { signal: new AbortController().signal })
}

/** What the model gets in place of `toolResponse`, or `undefined` when the result stays as it is. */
async function shaped(
  toolResponse: unknown,
  shapeMode: ClaudeAgentShapeMode = new ClaudeAgentShapeMode(),
): Promise<unknown> {
  const output = (await runHook(shapeMode, toolResponse)) as {
    hookSpecificOutput?: { hookEventName: string; updatedToolOutput?: unknown }
  }
  if (output.hookSpecificOutput === undefined) {
    expect(output).toEqual({})
    return undefined
  }
  expect(output.hookSpecificOutput.hookEventName).toBe("PostToolUse")
  return output.hookSpecificOutput.updatedToolOutput
}

function described(block: unknown): { path: string; mimeType: string; size: number; schema: { type: string } } {
  return JSON.parse(typeof block === "string" ? block : (block as { text: string }).text)
}

/** Calls the script tool as the agent does. */
async function runScript(shapeMode: ClaudeAgentShapeMode, code: string = "return 1"): Promise<unknown> {
  return shapeMode.runScriptTool.handler({ code }, undefined)
}

describe("ClaudeAgentShapeMode", () => {
  it("is exported from the claude-agent-sdk entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["ClaudeAgentShapeMode"])
    expect(entry.ClaudeAgentShapeMode).toBe(ClaudeAgentShapeMode)
  })

  it("gives the script tool in an MCP server of its own", () => {
    const shapeMode = new ClaudeAgentShapeMode()
    expect(shapeMode.toolName).toBe("mcp__shapemode__run_script")
    expect(shapeMode.runScriptTool.name).toBe("run_script")
    expect(shapeMode.runScriptTool.description).toContain("Run JavaScript")
    expect(Object.keys(shapeMode.runScriptTool.inputSchema)).toEqual(["code"])
    expect(shapeMode.mcpServer).toMatchObject({ type: "sdk", name: "shapemode" })
    expect(shapeMode.hook.matcher).toBe("mcp__.*")
  })

  it("gives the tool under a custom name", () => {
    const shapeMode = new ClaudeAgentShapeMode({ toolName: "query_results" })
    expect(shapeMode.toolName).toBe("mcp__shapemode__query_results")
    expect(shapeMode.runScriptTool.name).toBe("query_results")
  })

  describe("options", () => {
    it("gives the options of a query with shape mode in them", () => {
      const shapeMode = new ClaudeAgentShapeMode()
      expect(shapeMode.options()).toEqual({
        mcpServers: { shapemode: shapeMode.mcpServer },
        hooks: { PostToolUse: [shapeMode.hook] },
        allowedTools: ["mcp__shapemode__run_script"],
      })
    })

    it("keeps yours", () => {
      const shapeMode = new ClaudeAgentShapeMode()
      const billing = { type: "stdio", command: "billing" } as const
      const yours: HookCallbackMatcher = { hooks: [] }
      const options = shapeMode.options({
        model: "claude-opus-5-5",
        mcpServers: { billing },
        hooks: { PreToolUse: [yours], PostToolUse: [yours] },
        allowedTools: ["mcp__billing__search"],
      })
      expect(options).toEqual({
        model: "claude-opus-5-5",
        mcpServers: { billing, shapemode: shapeMode.mcpServer },
        hooks: { PreToolUse: [yours], PostToolUse: [yours, shapeMode.hook] },
        allowedTools: ["mcp__billing__search", "mcp__shapemode__run_script"],
      })
    })
  })

  describe("the hook", () => {
    it("replaces a large text with its schema, saved under the id of the tool call", async () => {
      const fileSystem = new RecordingFileSystem()
      const output = described(await shaped(largeRows, new ClaudeAgentShapeMode({ fileSystem })))

      expect(output.schema.type).toBe("array")
      expect(output.path).toBe("tool-results/call_1")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("names the script tool as the agent knows it", async () => {
      expect((await shaped(largeRows)) as string).toContain("call mcp__shapemode__run_script with")
    })

    it("handles a list that holds a single text, and keeps the rest of the block", async () => {
      const annotations = { audience: ["assistant"] }
      const [block, ...others] = (await shaped([{ type: "text", text: largeRows, annotations }])) as unknown[]
      expect(others).toEqual([])
      expect(block).toMatchObject({ type: "text", annotations })
      expect(described(block).path).toBe("tool-results/call_1")
    })

    it("handles a whole result, and keeps its other fields", async () => {
      const output = (await shaped({ content: [{ type: "text", text: largeRows }], _meta: { a: 1 } })) as {
        content: unknown[]
      }
      expect(output).toMatchObject({ _meta: { a: 1 } })
      expect(described(output.content[0]).path).toBe("tool-results/call_1")
    })

    it("saves the files and replaces them with their description", async () => {
      const fileSystem = new RecordingFileSystem()
      const text = { type: "text", text: "Here they are" }
      const output = (await shaped(
        [
          text,
          { type: "image", data: PNG, mimeType: "image/png" },
          { type: "image", data: PNG },
          { type: "audio", data: PNG, mimeType: "audio/wav" },
          { type: "resource", resource: { uri: "file:///a.pdf", mimeType: "application/pdf", blob: PNG } },
          { type: "resource", resource: { uri: "file:///a.bin", blob: PNG } },
          { type: "resource", resource: { uri: "file:///a.csv", mimeType: "text/csv", text: "a,b" } },
          { type: "resource", resource: { uri: "file:///a.txt", text: "abc" } },
        ],
        new ClaudeAgentShapeMode({ fileSystem }),
      )) as unknown[]

      expect(output[0]).toBe(text)
      expect(output.slice(1).map(described)).toMatchObject([
        { path: "tool-results/call_1/1", mimeType: "image/png", size: 3 },
        { path: "tool-results/call_1/2", mimeType: "image/*", size: 3 },
        { path: "tool-results/call_1/3", mimeType: "audio/wav", size: 3 },
        { path: "tool-results/call_1/4", mimeType: "application/pdf", size: 3 },
        { path: "tool-results/call_1/5", size: 3 },
        { path: "tool-results/call_1/6", mimeType: "text/csv", size: 3 },
        { path: "tool-results/call_1/7", mimeType: "text/plain", size: 3 },
      ])
      expect(described(output[5]).mimeType).toBeUndefined()
      expect([...(fileSystem.data.get("tool-results/call_1/4") as Uint8Array)]).toEqual([1, 2, 3])
    })

    it("leaves alone what there's nothing to swap in", async () => {
      const outputs = [
        "small",
        largeText,
        [{ type: "text", text: "small" }],
        [{ type: "text", text: 42 }],
        [
          { type: "text", text: largeRows },
          { type: "text", text: largeRows },
        ],
        [{ type: "image" }],
        [{ type: "resource" }],
        [{ type: "resource", resource: { uri: "file:///a.pdf" } }],
        [{ type: "resource_link", uri: "file:///a.pdf" }],
        ["not a block"],
        [{ text: largeRows }],
        { content: [{ type: "text", text: largeRows }], isError: true },
        { content: [{ type: "text", text: "small" }] },
        { content: largeRows },
        { rows: JSON.parse(largeRows) },
        42,
        null,
        undefined,
      ]
      for (const output of outputs) {
        expect(await shaped(output)).toBeUndefined()
      }
    })

    it("keeps an image when images are not stored", async () => {
      const shapeMode = new ClaudeAgentShapeMode({ storeImages: false })
      expect(await shaped([{ type: "image", data: PNG, mimeType: "image/png" }], shapeMode)).toBeUndefined()
    })

    it("only looks at MCP tools, after they ran, and not at the script tool", async () => {
      const shapeMode = new ClaudeAgentShapeMode()
      expect(await runHook(shapeMode, largeRows, "Bash")).toEqual({})
      expect(await runHook(shapeMode, largeRows, "mcp__billing__search", "PreToolUse")).toEqual({})
      expect(await runHook(shapeMode, largeRows, "mcp__shapemode__run_script")).toEqual({})
    })
  })

  it("runs a script on the stored results", async () => {
    const sandbox = new FakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
    const shapeMode = new ClaudeAgentShapeMode({ sandbox })
    await shaped(largeRows, shapeMode)

    expect(await runScript(shapeMode)).toEqual({ content: [{ type: "text", text: "500" }] })
    expect(sandbox.calls).toEqual([{ code: "return 1" }])
  })

  it("keeps the files of each scope apart, on the same file system", async () => {
    const fileSystem = new RecordingFileSystem()
    const sandbox = new FakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
    const shapeMode = new ClaudeAgentShapeMode({ fileSystem, sandbox, toolName: "query_results" })
    const first = shapeMode.scope("a")
    const second = shapeMode.scope("b")

    expect(first.toolName).toBe("mcp__shapemode__query_results")
    expect(first.runScriptTool.name).toBe("query_results")

    await shaped(largeRows, first)
    expect([...fileSystem.data.keys()]).toEqual(["tool-results/a/call_1"])
    expect(await runScript(first)).toEqual({ content: [{ type: "text", text: "500" }] })
    expect(JSON.stringify(await runScript(second))).toContain("Script failed")
  })

  it("works on an existing shape mode, whose tool name it keeps", async () => {
    const shapeMode = new ClaudeAgentShapeMode(new ShapeMode())
    expect(shapeMode.toolName).toBe("mcp__shapemode__run_script")
    expect(shapeMode.runScriptTool.name).toBe("run_script")
    expect(described(await shaped(largeRows, shapeMode)).path).toBe("tool-results/call_1")
  })
})
