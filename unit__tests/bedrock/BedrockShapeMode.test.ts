import type { ToolResultBlock, ToolResultContentBlock, ToolUseBlock } from "@aws-sdk/client-bedrock-runtime"
import { describe, expect, it } from "vitest"
import { BedrockShapeMode } from "../../src/bedrock/BedrockShapeMode.js"
import * as entry from "../../src/bedrock/index.js"
import { FakeSandbox, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

const bytes = new Uint8Array([1, 2, 3])

function toolUse(name: string = "search", input: ToolUseBlock["input"] = {}): ToolUseBlock {
  return { toolUseId: "call_1", name, input }
}

/** Answers a call to a tool named `search` that returns `content`, and gives the content the model gets. */
async function handle(shapeMode: BedrockShapeMode, content: ToolResultContentBlock[]): Promise<ToolResultBlock> {
  const { toolResult } = await shapeMode.handleToolUse(toolUse(), () => content)
  return toolResult
}

/** The type the model is told for a file a tool returned. */
async function mimeTypeOf(block: ToolResultContentBlock): Promise<unknown> {
  const { content } = await handle(new BedrockShapeMode(), [block])
  return JSON.parse(content?.[0]?.text ?? "").mimeType
}

const lengthOfCall1 = async (getData: (id: string) => Promise<unknown>): Promise<unknown> =>
  ((await getData("call_1")) as unknown[]).length

describe("BedrockShapeMode", () => {
  it("is exported from the bedrock entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["BedrockShapeMode"])
    expect(entry.BedrockShapeMode).toBe(BedrockShapeMode)
  })

  it("gives the script tool in the format of the Converse API", () => {
    const { toolSpec } = new BedrockShapeMode().tool
    expect(toolSpec.name).toBe("run_script")
    expect(toolSpec.description).toContain("Run JavaScript")
    expect(toolSpec.inputSchema?.json).toMatchObject({
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
    })
    expect(toolSpec.inputSchema?.json).not.toHaveProperty("$schema")
  })

  it("gives the tool under a custom name", () => {
    expect(new BedrockShapeMode({ toolName: "query_results" }).tool.toolSpec.name).toBe("query_results")
  })

  describe("handleToolUse", () => {
    it("runs the tool with the tool call, and awaits it", async () => {
      const seen: unknown[] = []
      const call = toolUse()
      const result = await new BedrockShapeMode().handleToolUse(call, async (given) => {
        seen.push(given)
        return [{ text: "small" }]
      })
      expect(seen).toEqual([call])
      expect(result).toEqual({ toolResult: { toolUseId: "call_1", content: [{ text: "small" }], status: "success" } })
    })

    it("replaces a large text with its schema, saved under the id of the tool call", async () => {
      const fileSystem = new RecordingFileSystem()
      const { content } = await handle(new BedrockShapeMode({ fileSystem }), [{ text: largeRows }])

      const shaped = JSON.parse(content?.[0]?.text ?? "")
      expect(shaped.schema.type).toBe("array")
      expect(shaped.path).toBe("tool-results/call_1")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("replaces a large JSON value with a text that holds its schema", async () => {
      const fileSystem = new RecordingFileSystem()
      const { content } = await handle(new BedrockShapeMode({ fileSystem }), [{ json: JSON.parse(largeRows) }])

      expect(content).toHaveLength(1)
      expect(JSON.parse(content?.[0]?.text ?? "").schema.type).toBe("array")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("leaves alone what a schema wouldn't help with", async () => {
      const shapeMode = new BedrockShapeMode()
      const small = [{ json: { count: 1 } }]
      const text = [{ text: largeText }]
      const several = [{ text: largeRows }, { text: largeRows }]
      const pointer: ToolResultContentBlock[] = [
        { image: { format: "png", source: { s3Location: { uri: "s3://bucket/a.png" } } } },
      ]
      for (const content of [small, text, several, pointer, []]) {
        expect((await handle(shapeMode, content)).content).toBe(content)
      }
    })

    it("saves the files and replaces them with their description", async () => {
      const fileSystem = new RecordingFileSystem()
      const text = { text: "Here they are" }
      const { content } = await handle(new BedrockShapeMode({ fileSystem }), [
        text,
        { document: { format: "pdf", name: "report", source: { bytes } } },
        { image: { format: "png", source: { bytes } } },
      ])

      expect(content?.[0]).toBe(text)
      expect(JSON.parse(content?.[1]?.text ?? "")).toMatchObject({
        path: "tool-results/call_1/1",
        mimeType: "application/pdf",
        size: 3,
      })
      expect(JSON.parse(content?.[2]?.text ?? "")).toMatchObject({ path: "tool-results/call_1/2" })
      expect(fileSystem.data.get("tool-results/call_1/1")).toBe(bytes)
    })

    it("tells the type of a file from its kind and its format", async () => {
      expect(await mimeTypeOf({ image: { format: "jpeg", source: { bytes } } })).toBe("image/jpeg")
      expect(await mimeTypeOf({ image: { format: undefined, source: { bytes } } })).toBe("image/*")
      expect(await mimeTypeOf({ video: { format: "mp4", source: { bytes } } })).toBe("video/mp4")
      expect(await mimeTypeOf({ video: { format: "three_gp", source: { bytes } } })).toBe("video/3gpp")
      expect(await mimeTypeOf({ document: { format: "csv", name: "a", source: { bytes } } })).toBe("text/csv")
      expect(await mimeTypeOf({ document: { name: "a", source: { bytes } } })).toBeUndefined()
    })

    it("saves a document given as text", async () => {
      const fileSystem = new RecordingFileSystem()
      const shapeMode = new BedrockShapeMode({ fileSystem })
      const { content } = await handle(shapeMode, [{ document: { name: "notes", source: { text: "hello" } } }])

      expect(JSON.parse(content?.[0]?.text ?? "")).toMatchObject({ mimeType: "text/plain", size: 5 })
      expect(fileSystem.data.get("tool-results/call_1")).toEqual(new TextEncoder().encode("hello"))
      expect(await mimeTypeOf({ document: { format: "md", name: "a", source: { text: "# Hi" } } })).toBe(
        "text/markdown",
      )
    })

    it("keeps the files it didn't save in the result", async () => {
      const content: ToolResultContentBlock[] = [{ image: { format: "png", source: { bytes } } }]
      expect((await handle(new BedrockShapeMode({ storeImages: false }), content)).content).toBe(content)
    })

    it("runs a call to the script tool itself, on the stored results", async () => {
      const sandbox = new FakeSandbox(lengthOfCall1)
      const shapeMode = new BedrockShapeMode({ sandbox })
      await handle(shapeMode, [{ text: largeRows }])

      const result = await shapeMode.handleToolUse(toolUse("run_script", { code: "return 1" }), () => {
        throw new Error("The script tool is not yours to run")
      })
      expect(result).toEqual({ toolResult: { toolUseId: "call_1", content: [{ text: "500" }], status: "success" } })
      expect(sandbox.calls).toEqual([{ code: "return 1" }])
    })

    it("tells the model when the input of the script tool is wrong", async () => {
      const { toolResult } = await new BedrockShapeMode().handleToolUse(toolUse("run_script", {}), () => [])
      expect(toolResult.status).toBe("error")
      expect(toolResult.content?.[0]?.text).toContain("Invalid input")
    })
  })

  describe("handleToolResult", () => {
    it("leaves alone a result that reports an error, has no content or has no id", async () => {
      const shapeMode = new BedrockShapeMode()
      const content = [{ text: largeRows }]
      const results: ToolResultBlock[] = [
        { toolUseId: "call_1", content, status: "error" },
        { toolUseId: "call_1", content: undefined },
        { toolUseId: undefined, content },
      ]
      for (const result of results) {
        expect(await shapeMode.handleToolResult(result)).toBe(result)
      }
    })

    it("keeps every other field of the result", async () => {
      const result = await new BedrockShapeMode().handleToolResult({
        toolUseId: "call_7",
        content: [{ text: largeRows }],
        type: "custom",
      })
      expect(result).toMatchObject({ toolUseId: "call_7", type: "custom" })
      expect(JSON.parse(result.content?.[0]?.text ?? "").path).toBe("tool-results/call_7")
    })
  })

  describe("scope", () => {
    it("keeps the files of each scope apart, on the same file system", async () => {
      const fileSystem = new RecordingFileSystem()
      const shapeMode = new BedrockShapeMode({ fileSystem, sandbox: new FakeSandbox(lengthOfCall1) })
      const first = shapeMode.scope("a")
      const second = shapeMode.scope("b")

      await handle(first, [{ text: largeRows }])
      expect([...fileSystem.data.keys()]).toEqual(["tool-results/a/call_1"])
      expect(first.tool).toEqual(shapeMode.tool)

      const script = toolUse("run_script", { code: "x" })
      expect((await first.handleToolUse(script, () => [])).toolResult.content).toEqual([{ text: "500" }])
      expect((await second.handleToolUse(script, () => [])).toolResult.content?.[0]?.text).toContain("Script failed")
    })
  })
})
