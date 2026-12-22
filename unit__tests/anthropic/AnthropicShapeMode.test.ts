import type Anthropic from "@anthropic-ai/sdk"
import { describe, expect, it } from "vitest"
import { AnthropicShapeMode } from "../../src/anthropic/AnthropicShapeMode.js"
import * as entry from "../../src/anthropic/index.js"
import { FakeSandbox, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

type ToolResult = Anthropic.Messages.ToolResultBlockParam
type Content = ToolResult["content"]

const PNG = "AQID"
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } } as const
const pdf = { type: "document", source: { type: "base64", media_type: "application/pdf", data: PNG } } as const

function toolUse(name: string = "search", input: unknown = {}): { id: string; name: string; input: unknown } {
  return { id: "call_1", name, input }
}

/** Answers a call to a tool named `search` that returns `content`. */
async function handle(shapeMode: AnthropicShapeMode, content: Content): Promise<ToolResult> {
  return shapeMode.handleToolUse(toolUse(), () => content)
}

describe("AnthropicShapeMode", () => {
  it("is exported from the anthropic entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["AnthropicShapeMode"])
    expect(entry.AnthropicShapeMode).toBe(AnthropicShapeMode)
  })

  it("gives the script tool in Anthropic's format", () => {
    const { tool } = new AnthropicShapeMode()
    expect(tool.name).toBe("run_script")
    expect(tool.description).toContain("Run JavaScript")
    expect(tool.input_schema).toMatchObject({
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
    })
    expect(tool.input_schema).not.toHaveProperty("$schema")
  })

  it("gives the tool under a custom name", () => {
    expect(new AnthropicShapeMode({ toolName: "query_results" }).tool.name).toBe("query_results")
  })

  describe("handleToolUse", () => {
    it("runs the tool with the tool call, and awaits it", async () => {
      const seen: unknown[] = []
      const call = toolUse("search", { q: "x" })
      const result = await new AnthropicShapeMode().handleToolUse(call, async (given) => {
        seen.push(given)
        return "small"
      })
      expect(seen).toEqual([call])
      expect(result).toEqual({ type: "tool_result", tool_use_id: "call_1", content: "small" })
    })

    it("replaces a large text with its schema, saved under the id of the tool call", async () => {
      const fileSystem = new RecordingFileSystem()
      const result = await handle(new AnthropicShapeMode({ fileSystem }), largeRows)

      const shaped = JSON.parse(result.content as string)
      expect(shaped.schema.type).toBe("array")
      expect(shaped.path).toBe("tool-results/call_1")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
      expect(result).toMatchObject({ type: "tool_result", tool_use_id: "call_1" })
    })

    it("leaves alone a large text that is not JSON, and a result without content", async () => {
      const shapeMode = new AnthropicShapeMode()
      expect((await handle(shapeMode, largeText)).content).toBe(largeText)
      expect(await handle(shapeMode, undefined)).toEqual({
        type: "tool_result",
        tool_use_id: "call_1",
        content: undefined,
      })
    })

    it("handles a list that holds a single text, and keeps the rest of the block", async () => {
      const cache_control = { type: "ephemeral" } as const
      const result = await handle(new AnthropicShapeMode(), [{ type: "text", text: largeRows, cache_control }])

      const [block, ...others] = result.content as Anthropic.Messages.TextBlockParam[]
      expect(others).toEqual([])
      expect(block?.cache_control).toBe(cache_control)
      expect(JSON.parse(block?.text ?? "").path).toBe("tool-results/call_1")
    })

    it("leaves alone a list with several texts, an empty one and one that holds something else", async () => {
      const shapeMode = new AnthropicShapeMode()
      const several: Content = [
        { type: "text", text: largeRows },
        { type: "text", text: largeRows },
      ]
      const pointer: Content = [{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }]
      expect((await handle(shapeMode, several)).content).toBe(several)
      expect((await handle(shapeMode, [])).content).toEqual([])
      expect((await handle(shapeMode, pointer)).content).toBe(pointer)
    })

    it("saves a file and replaces it with its description", async () => {
      const fileSystem = new RecordingFileSystem()
      const text = { type: "text", text: "Here it is" } as const
      const result = await handle(new AnthropicShapeMode({ fileSystem }), [text, pdf])

      const [first, second] = result.content as Anthropic.Messages.TextBlockParam[]
      expect(first).toBe(text)
      expect(JSON.parse(second?.text ?? "")).toMatchObject({
        path: "tool-results/call_1",
        mimeType: "application/pdf",
        size: 3,
      })
      expect(fileSystem.data.get("tool-results/call_1")).toEqual(Buffer.from([1, 2, 3]))
    })

    it("saves several files under the id and their position", async () => {
      const fileSystem = new RecordingFileSystem()
      await handle(new AnthropicShapeMode({ fileSystem }), [image, pdf])
      expect([...fileSystem.data.keys()]).toEqual(["tool-results/call_1/1", "tool-results/call_1/2"])
    })

    it("keeps the files it didn't save in the result", async () => {
      const shapeMode = new AnthropicShapeMode({ storeImages: false })

      const onlyImage: Content = [image]
      expect((await handle(shapeMode, onlyImage)).content).toBe(onlyImage)

      const [first, second] = (await handle(shapeMode, [image, pdf])).content as Anthropic.Messages.TextBlockParam[]
      expect(first).toBe(image)
      expect(JSON.parse(second?.text ?? "").path).toBe("tool-results/call_1/2")
    })

    it("runs a call to the script tool itself, on the stored results", async () => {
      const fileSystem = new RecordingFileSystem()
      const sandbox = new FakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
      const shapeMode = new AnthropicShapeMode({ fileSystem, sandbox })
      await handle(shapeMode, largeRows)

      const result = await shapeMode.handleToolUse(toolUse("run_script", { code: "return 1" }), () => {
        throw new Error("The script tool is not yours to run")
      })
      expect(result).toEqual({ type: "tool_result", tool_use_id: "call_1", content: "500" })
      expect(sandbox.calls).toEqual([{ code: "return 1" }])
    })

    it("does not shape the output of a script", async () => {
      const sandbox = new FakeSandbox(async () => JSON.parse(largeRows).slice(0, 100))
      const shapeMode = new AnthropicShapeMode({ sandbox })
      const result = await shapeMode.handleToolUse(toolUse("run_script", { code: "x" }), () => "")
      expect(result.content).toContain("inv_0")
    })

    it("tells the model when the input of the script tool is wrong", async () => {
      const sandbox = new FakeSandbox()
      const shapeMode = new AnthropicShapeMode({ sandbox })
      const result = await shapeMode.handleToolUse(toolUse("run_script", { script: "return 1" }), () => "")
      expect(result).toMatchObject({ is_error: true, content: expect.stringContaining("Invalid input") })
      expect(sandbox.calls).toEqual([])
    })

    it("lets an error of the tool through", async () => {
      const failing = new AnthropicShapeMode().handleToolUse(toolUse(), () => {
        throw new Error("down")
      })
      await expect(failing).rejects.toThrow("down")
    })
  })

  describe("handleToolResult", () => {
    it("hands back the very same result when nothing changed", async () => {
      const result: ToolResult = { type: "tool_result", tool_use_id: "call_1", content: "small" }
      expect(await new AnthropicShapeMode().handleToolResult(result)).toBe(result)
    })

    it("leaves a result that reports an error alone", async () => {
      const result: ToolResult = { type: "tool_result", tool_use_id: "call_1", content: largeRows, is_error: true }
      expect(await new AnthropicShapeMode().handleToolResult(result)).toBe(result)
    })

    it("keeps every other field of the result", async () => {
      const cache_control = { type: "ephemeral" } as const
      const result = await new AnthropicShapeMode().handleToolResult({
        type: "tool_result",
        tool_use_id: "call_7",
        content: largeRows,
        cache_control,
      })
      expect(result.cache_control).toBe(cache_control)
      expect(JSON.parse(result.content as string).path).toBe("tool-results/call_7")
    })
  })

  describe("scope", () => {
    it("keeps the files of each scope apart, on the same file system", async () => {
      const fileSystem = new RecordingFileSystem()
      const sandbox = new FakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
      const shapeMode = new AnthropicShapeMode({ fileSystem, sandbox })
      const first = shapeMode.scope("a")
      const second = shapeMode.scope("b")

      const result = await handle(first, largeRows)
      expect(JSON.parse(result.content as string).path).toBe("tool-results/call_1")
      expect([...fileSystem.data.keys()]).toEqual(["tool-results/a/call_1"])
      expect(first.tool).toEqual(shapeMode.tool)

      const script = toolUse("run_script", { code: "x" })
      expect((await first.handleToolUse(script, () => "")).content).toBe("500")
      expect((await second.handleToolUse(script, () => "")).content).toContain("Script failed")
    })
  })
})
