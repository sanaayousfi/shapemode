import { generateText, isStepCount, type Tool, tool } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import * as entry from "../../src/ai-sdk/index.js"
import { shapeModeTools } from "../../src/ai-sdk/shapeModeTools.js"
import { ShapeMode } from "../../src/core/ShapeMode.js"
import type { ShapeModeOptions } from "../../src/core/types.js"
import { FakeSandbox, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

type ModelOutput = Awaited<ReturnType<NonNullable<Tool["toModelOutput"]>>>
type Content = Extract<ModelOutput, { type: "content" }>
type Part = Content["value"][number]

const bytes = new Uint8Array([1, 2, 3])

/** A tool named `search`. Without `toModelOutput`, the AI SDK decides what the model gets. */
function search(toModelOutput?: () => ModelOutput): Tool {
  return tool({
    description: "Search invoices",
    inputSchema: z.object({}),
    execute: async (): Promise<unknown> => JSON.parse(largeRows),
    ...(toModelOutput && { toModelOutput }),
  })
}

/** What the model gets for `output`, as the answer to the call `call_1` to a shaped `search`. */
async function modelOutput(
  output: unknown,
  options?: ShapeModeOptions | ShapeMode,
  original: Tool = search(),
): Promise<ModelOutput> {
  const tools = shapeModeTools({ search: original }, options)
  const toModelOutput = tools.search.toModelOutput as NonNullable<Tool["toModelOutput"]>
  return toModelOutput({ toolCallId: "call_1", input: {}, output })
}

/** Same, for a tool whose own `toModelOutput` gives a list of parts. */
async function modelContent(parts: Part[], options?: ShapeModeOptions): Promise<Part[]> {
  const given: ModelOutput = { type: "content", value: parts }
  const output = await modelOutput(
    undefined,
    options,
    search((): ModelOutput => given),
  )
  return (output as Content).value
}

function described(part: Part | undefined): { path: string; mimeType: string; size: number } {
  return JSON.parse((part as { text: string }).text)
}

describe("shapeModeTools", () => {
  it("is exported from the ai-sdk entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["shapeModeTools"])
    expect(entry.shapeModeTools).toBe(shapeModeTools)
  })

  it("gives back the same tools, plus the script tool", () => {
    const original = search()
    const tools = shapeModeTools({ search: original })
    expect(Object.keys(tools)).toEqual(["search", "run_script"])
    expect(tools.search.description).toBe("Search invoices")
    expect(tools.search.execute).toBe(original.execute)
    expect(tools.run_script?.description).toContain("Run JavaScript")
  })

  it("gives the script tool under a custom name", () => {
    expect(Object.keys(shapeModeTools({}, { toolName: "query_results" }))).toEqual(["query_results"])
  })

  it("leaves a tool the provider runs as it is", () => {
    const original = {
      type: "provider",
      isProviderExecuted: true,
      id: "p.search",
      args: {},
      inputSchema: z.object({}),
    } as Tool
    expect(shapeModeTools({ webSearch: original }).webSearch).toBe(original)
  })

  it("shapes a tool the provider defines and we run", async () => {
    const original = {
      type: "provider",
      isProviderExecuted: false,
      id: "p.bash",
      args: {},
      inputSchema: z.object({}),
    } as Tool
    const output = await modelOutput(largeRows, undefined, original)
    expect(JSON.parse((output as { value: string }).value).path).toBe("tool-results/call_1")
  })

  describe("what the model receives", () => {
    it("is the schema of a large text, saved under the id of the tool call", async () => {
      const fileSystem = new RecordingFileSystem()
      const output = await modelOutput(largeRows, { fileSystem })

      expect(output.type).toBe("text")
      const shaped = JSON.parse((output as { value: string }).value)
      expect(shaped.schema.type).toBe("array")
      expect(shaped.path).toBe("tool-results/call_1")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("is the schema of a large JSON value, as a text", async () => {
      const fileSystem = new RecordingFileSystem()
      const output = await modelOutput(JSON.parse(largeRows), { fileSystem })

      expect(output.type).toBe("text")
      expect(JSON.parse((output as { value: string }).value).schema.type).toBe("array")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("is what the AI SDK would have given for anything else", async () => {
      expect(await modelOutput("small")).toEqual({ type: "text", value: "small" })
      expect(await modelOutput(largeText)).toEqual({ type: "text", value: largeText })
      expect(await modelOutput({ count: 1 })).toEqual({ type: "json", value: { count: 1 } })
      expect(await modelOutput(undefined)).toEqual({ type: "json", value: null })
    })

    it("goes through the tool's own toModelOutput first", async () => {
      const calls: unknown[] = []
      const original = tool({
        inputSchema: z.object({}),
        toModelOutput: async (call: unknown): Promise<ModelOutput> => {
          calls.push(call)
          return { type: "text", value: largeRows, providerOptions: { p: { a: 1 } } }
        },
      })
      const output = await modelOutput("raw", undefined, original)

      expect(calls).toEqual([{ toolCallId: "call_1", input: {}, output: "raw" }])
      expect(output).toMatchObject({ type: "text", providerOptions: { p: { a: 1 } } })
      expect(JSON.parse((output as { value: string }).value).path).toBe("tool-results/call_1")
    })

    it("leaves an error and a denied call alone", async () => {
      const error: ModelOutput = { type: "error-text", value: largeRows }
      const denied: ModelOutput = { type: "execution-denied" }
      expect(
        await modelOutput(
          undefined,
          undefined,
          search((): ModelOutput => error),
        ),
      ).toBe(error)
      expect(
        await modelOutput(
          undefined,
          undefined,
          search((): ModelOutput => denied),
        ),
      ).toBe(denied)
    })

    it("handles a list that holds a single text, and keeps the rest of the part", async () => {
      const providerOptions = { p: { a: 1 } }
      const [part, ...others] = await modelContent([{ type: "text", text: largeRows, providerOptions }])
      expect(others).toEqual([])
      expect(part).toMatchObject({ type: "text", providerOptions })
      expect(described(part).path).toBe("tool-results/call_1")
    })

    it("leaves alone a list with several texts, and one that only points to a file", async () => {
      const several: Part[] = [
        { type: "text", text: largeRows },
        { type: "text", text: largeRows },
      ]
      const pointers: Part[] = [
        { type: "file", mediaType: "image/png", data: { type: "url", url: new URL("https://example.com/a.png") } },
        { type: "file-url", url: "https://example.com/a.png" },
      ]
      expect(await modelContent(several)).toBe(several)
      expect(await modelContent(pointers.slice(1))).toEqual(pointers.slice(1))
      expect(await modelContent([])).toEqual([])
      expect(await modelContent(pointers)).toBe(pointers)
    })

    it("saves the files, however their content is given", async () => {
      const fileSystem = new RecordingFileSystem()
      const text: Part = { type: "text", text: "Here they are" }
      const parts = await modelContent(
        [
          text,
          { type: "file", mediaType: "application/pdf", data: { type: "data", data: "AQID" } },
          { type: "file", mediaType: "application/pdf", data: { type: "data", data: bytes } },
          { type: "file", mediaType: "application/pdf", data: { type: "data", data: bytes.buffer } },
          { type: "file", mediaType: "text/csv", data: { type: "text", text: "a,b" } },
          { type: "file-data", mediaType: "application/pdf", data: "AQID" },
          { type: "image-data", mediaType: "image/png", data: "AQID" },
        ],
        { fileSystem },
      )

      expect(parts[0]).toBe(text)
      expect(parts.slice(1).map((part) => described(part))).toMatchObject([
        { path: "tool-results/call_1/1", mimeType: "application/pdf", size: 3 },
        { path: "tool-results/call_1/2", mimeType: "application/pdf", size: 3 },
        { path: "tool-results/call_1/3", mimeType: "application/pdf", size: 3 },
        { path: "tool-results/call_1/4", mimeType: "text/csv", size: 3 },
        { path: "tool-results/call_1/5", mimeType: "application/pdf", size: 3 },
        { path: "tool-results/call_1/6", mimeType: "image/png", size: 3 },
      ])
      for (const position of [1, 2, 3, 5, 6]) {
        expect([...(fileSystem.data.get(`tool-results/call_1/${position}`) as Uint8Array)]).toEqual([1, 2, 3])
      }
      expect(fileSystem.data.get("tool-results/call_1/4")).toEqual(new TextEncoder().encode("a,b"))
    })

    it("knows an image when only its kind is given", async () => {
      const image: Part[] = [{ type: "file", mediaType: "image", data: { type: "data", data: bytes } }]
      expect(described((await modelContent(image))[0]).mimeType).toBe("image/*")
      expect(await modelContent(image, { storeImages: false })).toBe(image)
    })
  })

  describe("the script tool", () => {
    it("runs a script on the results stored for the model", async () => {
      const sandbox = new FakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
      const tools = shapeModeTools({ search: search() }, { sandbox })
      await tools.search.toModelOutput?.({ toolCallId: "call_1", input: {}, output: largeRows })

      const execute = tools.run_script?.execute as unknown as (input: { code: string }) => Promise<string>
      const output = await execute({ code: "return 1" })
      expect(output).toBe("500")
      expect(sandbox.calls).toEqual([{ code: "return 1" }])
    })

    it("is not shaped", () => {
      expect(shapeModeTools({}).run_script?.toModelOutput).toBeUndefined()
    })
  })

  it("works on an existing shape mode, a scope for instance", async () => {
    const fileSystem = new RecordingFileSystem()
    const shapeMode = new ShapeMode({ fileSystem })
    await modelOutput(largeRows, shapeMode.scope("chat-1"))
    expect([...fileSystem.data.keys()]).toEqual(["tool-results/chat-1/call_1"])
  })

  it("keeps the data out of what generateText sends to the model, and in what it gives to your code", async () => {
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    }
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [{ type: "tool-call", toolCallId: "call_1", toolName: "search", input: "{}" }],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage,
          warnings: [],
        },
        {
          content: [{ type: "text", text: "Done" }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        },
      ],
    })

    const result = await generateText({
      model,
      tools: shapeModeTools({ search: search() }),
      stopWhen: isStepCount(3),
      prompt: "How many invoices are open?",
    })

    // The second call to the model holds the schema, not the 500 rows.
    const secondPrompt = JSON.stringify(model.doGenerateCalls[1]?.prompt)
    expect(secondPrompt).toContain("tool-results/call_1")
    expect(secondPrompt).not.toContain("inv_42")
    expect(model.doGenerateCalls[0]?.tools?.map((given) => given.name)).toEqual(["search", "run_script"])

    // Your code still gets what the tool returned.
    expect(result.steps[0]?.toolResults[0]?.output).toHaveLength(500)
    expect(result.text).toBe("Done")
  })
})
