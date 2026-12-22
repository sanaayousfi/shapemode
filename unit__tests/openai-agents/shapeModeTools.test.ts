import {
  Agent,
  type FunctionTool,
  type Model,
  type ModelRequest,
  type ModelResponse,
  RunContext,
  run,
  type Tool,
  tool,
  Usage,
  webSearchTool,
} from "@openai/agents"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { ShapeMode } from "../../src/core/ShapeMode.js"
import type { ShapeModeOptions } from "../../src/core/types.js"
import * as entry from "../../src/openai-agents/index.js"
import { shapeModeTools } from "../../src/openai-agents/shapeModeTools.js"
import { FakeSandbox, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

const bytes = new Uint8Array([1, 2, 3])
const PNG_URL = "data:image/png;base64,AQID"

/** A function tool named `search` that returns `output`. */
function search(output: unknown): Tool {
  return tool({
    name: "search",
    description: "Search invoices",
    parameters: z.object({}),
    execute: async (): Promise<unknown> => output,
  }) as Tool
}

/** Calls a function tool as a run does: with the tool call it answers, or without when `callId` is not given. */
async function invoke(given: Tool | undefined, callId?: string, input: string = "{}"): Promise<unknown> {
  const toolCall = { type: "function_call", callId, name: "search", arguments: input } as const
  const details = callId === undefined ? undefined : { toolCall: { ...toolCall, callId } }
  return (given as FunctionTool).invoke(new RunContext(), input, details)
}

/** What the agent gets when a shaped `search` returns `output`, as the answer to the call `call_1`. */
async function shaped(output: unknown, options?: ShapeModeOptions | ShapeMode): Promise<unknown> {
  const [first] = shapeModeTools([search(output)], options)
  return invoke(first, "call_1")
}

function described(block: unknown): { path: string; mimeType: string; size: number; schema: { type: string } } {
  return JSON.parse(typeof block === "string" ? block : (block as { text: string }).text)
}

describe("shapeModeTools (OpenAI Agents)", () => {
  it("is exported from the openai-agents entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["shapeModeTools"])
    expect(entry.shapeModeTools).toBe(shapeModeTools)
  })

  it("gives back the same tools, plus the script tool", () => {
    const original = search("small") as FunctionTool
    const [first, script] = shapeModeTools([original]) as FunctionTool[]
    expect(first).toMatchObject({ type: "function", name: "search", description: "Search invoices" })
    expect(first?.parameters).toBe(original.parameters)
    expect(script).toMatchObject({ type: "function", name: "run_script" })
    expect(script?.description).toContain("Run JavaScript")
    expect(script?.parameters).toMatchObject({ properties: { code: { type: "string" } }, required: ["code"] })
  })

  it("gives the script tool under a custom name", () => {
    expect(shapeModeTools([], { toolName: "query_results" }).map((given) => given.name)).toEqual(["query_results"])
  })

  it("leaves a hosted tool, and a tool with an output schema, as they are", async () => {
    const hosted = webSearchTool()
    const typed = tool({
      name: "count",
      description: "Count invoices",
      parameters: z.object({}),
      outputSchema: z.object({ count: z.number() }),
      execute: async (): Promise<{ count: number }> => ({ count: 1 }),
    }) as Tool
    const [first, second] = shapeModeTools([hosted, typed])
    expect(first).toBe(hosted)
    expect(second).toBe(typed)
  })

  describe("what the agent receives", () => {
    it("is the schema of a large text, saved under the id of the tool call", async () => {
      const fileSystem = new RecordingFileSystem()
      const output = described(await shaped(largeRows, { fileSystem }))
      expect(output.schema.type).toBe("array")
      expect(output.path).toBe("tool-results/call_1")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("is the schema of a large value, as a text", async () => {
      const fileSystem = new RecordingFileSystem()
      const output = await shaped(JSON.parse(largeRows), { fileSystem })
      expect(described(output).schema.type).toBe("array")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("is what the tool returned for anything else", async () => {
      const small = { count: 1 }
      const circular: Record<string, unknown> = {}
      circular.self = circular
      for (const output of ["small", largeText, small, 42, circular, []]) {
        expect(await shaped(output)).toBe(output)
      }
      expect(await shaped(undefined)).toBeUndefined()
    })

    it("handles a single text block, alone or in a list, and keeps the rest of the block", async () => {
      const block = { type: "text", text: largeRows, providerData: { a: 1 } }

      const alone = await shaped(block)
      expect(alone).toMatchObject({ type: "text", providerData: { a: 1 } })
      expect(described(alone).path).toBe("tool-results/call_1")

      const [inList, ...others] = (await shaped([block])) as unknown[]
      expect(others).toEqual([])
      expect(described(inList).path).toBe("tool-results/call_1")
    })

    it("leaves alone small blocks, several texts and blocks that only point to a file", async () => {
      const outputs = [
        { type: "text", text: "small" },
        { type: "text", text: 42 },
        [
          { type: "text", text: largeRows },
          { type: "text", text: largeRows },
        ],
        { type: "image", image: "https://example.com/a.png" },
        { type: "image", image: { url: "https://example.com/a.png" } },
        { type: "image" },
        { type: "file", file: { id: "file_1" } },
      ]
      for (const output of outputs) {
        expect(await shaped(output)).toBe(output)
      }
    })

    it("saves the files, however their content is given", async () => {
      const fileSystem = new RecordingFileSystem()
      const text = { type: "text", text: "Here they are" }
      const output = (await shaped(
        [
          text,
          { type: "image", image: PNG_URL },
          { type: "image", image: { data: bytes } },
          { type: "image", image: { data: "AQID", mediaType: "image/jpeg" } },
          { type: "image", image: "data:;base64,AQID" },
          { type: "file", file: { data: PNG_URL, mediaType: "application/pdf", filename: "a.pdf" } },
          { type: "file", file: "data:text/csv;base64,AQID" },
        ],
        { fileSystem },
      )) as unknown[]

      expect(output[0]).toBe(text)
      expect(output.slice(1).map(described)).toMatchObject([
        { path: "tool-results/call_1/1", mimeType: "image/png", size: 3 },
        { path: "tool-results/call_1/2", mimeType: "image/*", size: 3 },
        { path: "tool-results/call_1/3", mimeType: "image/jpeg", size: 3 },
        { path: "tool-results/call_1/4", mimeType: "image/*", size: 3 },
        { path: "tool-results/call_1/5", mimeType: "application/pdf", size: 3 },
        { path: "tool-results/call_1/6", mimeType: "text/csv", size: 3 },
      ])
      for (const position of [1, 2, 3, 4, 5, 6]) {
        expect([...(fileSystem.data.get(`tool-results/call_1/${position}`) as Uint8Array)]).toEqual([1, 2, 3])
      }
    })

    it("replaces a single file block with a text block, and keeps an image when images are not stored", async () => {
      const image = { type: "image", image: PNG_URL }
      expect(described(await shaped(image)).path).toBe("tool-results/call_1")
      expect(await shaped(image, { storeImages: false })).toBe(image)
    })

    it("saves the result of a tool called outside a run under an id of its own", async () => {
      const fileSystem = new RecordingFileSystem()
      const [first] = shapeModeTools([search(largeRows)], { fileSystem })
      const { path } = described(await invoke(first))
      expect(path).toMatch(/^tool-results\/[0-9a-f-]{36}$/)
      expect([...fileSystem.data.keys()]).toEqual([path])
    })
  })

  it("runs a script on the stored results, and does not shape its output", async () => {
    const sandbox = new FakeSandbox(async (getData) => (await getData("call_1")) as unknown[])
    const [first, script] = shapeModeTools([search(largeRows)], { sandbox })
    await invoke(first, "call_1")

    const output = await invoke(script, "call_2", '{"code":"return 1"}')
    expect(output).toContain("inv_42")
    expect(sandbox.calls).toEqual([{ code: "return 1" }])
  })

  it("works on an existing shape mode, a scope for instance", async () => {
    const fileSystem = new RecordingFileSystem()
    await shaped(largeRows, new ShapeMode({ fileSystem }).scope("chat-1"))
    expect([...fileSystem.data.keys()]).toEqual(["tool-results/chat-1/call_1"])
  })

  it("keeps the data out of what an agent sends to the model", async () => {
    const requests: ModelRequest[] = []
    const replies: ModelResponse["output"][] = [
      [{ type: "function_call", callId: "call_1", name: "search", arguments: "{}", status: "completed" }],
      [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Done" }] }],
    ]
    const model: Model = {
      getResponse: async (request: ModelRequest): Promise<ModelResponse> => {
        requests.push(request)
        return { usage: new Usage(), output: replies[requests.length - 1] ?? [] }
      },
      getStreamedResponse: (): never => {
        throw new Error("Not streamed")
      },
    }

    const agent = new Agent({ name: "Billing", model, tools: shapeModeTools([search(JSON.parse(largeRows))]) })
    const result = await run(agent, "How many invoices are open?")

    const secondInput = JSON.stringify(requests[1]?.input)
    expect(secondInput).toContain("tool-results/call_1")
    expect(secondInput).not.toContain("inv_42")
    expect(requests[0]?.tools.map((given) => given.name)).toEqual(["search", "run_script"])
    expect(result.finalOutput).toBe("Done")
  })
})
