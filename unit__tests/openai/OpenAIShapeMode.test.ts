import type OpenAI from "openai"
import { describe, expect, it } from "vitest"
import * as entry from "../../src/openai/index.js"
import { OpenAIShapeMode } from "../../src/openai/OpenAIShapeMode.js"
import { FakeSandbox, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

type ChatToolCall = OpenAI.Chat.Completions.ChatCompletionMessageToolCall
type ChatToolMessage = OpenAI.Chat.Completions.ChatCompletionToolMessageParam
type FunctionCallOutput = OpenAI.Responses.ResponseInputItem.FunctionCallOutput
type FunctionOutput = FunctionCallOutput["output"]
type InputText = OpenAI.Responses.ResponseInputTextContent

const PDF_URL = "data:application/pdf;base64,AQID"
const PNG_URL = "data:image/png;base64,AQID"

function toolCall(name: string = "search", args: string = "{}"): ChatToolCall {
  return { id: "call_1", type: "function", function: { name, arguments: args } }
}

function functionCall(
  name: string = "search",
  args: string = "{}",
): { call_id: string; name: string; arguments: string } {
  return { call_id: "call_1", name, arguments: args }
}

const lengthOfCall1 = async (getData: (id: string) => Promise<unknown>): Promise<unknown> =>
  ((await getData("call_1")) as unknown[]).length

describe("OpenAIShapeMode", () => {
  it("is exported from the openai entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["OpenAIShapeMode"])
    expect(entry.OpenAIShapeMode).toBe(OpenAIShapeMode)
  })

  it("gives the script tool in the formats of both APIs", () => {
    const { chatTool, responsesTool } = new OpenAIShapeMode()
    const parameters = {
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
      additionalProperties: false,
    }

    expect(chatTool).toMatchObject({ type: "function", function: { name: "run_script", strict: true, parameters } })
    expect(chatTool.function.description).toContain("Run JavaScript")
    expect(chatTool.function.parameters).not.toHaveProperty("$schema")

    expect(responsesTool).toMatchObject({ type: "function", name: "run_script", strict: true, parameters })
    expect(responsesTool.description).toContain("Run JavaScript")
  })

  it("gives the tool under a custom name", () => {
    const { chatTool, responsesTool } = new OpenAIShapeMode({ toolName: "query_results" })
    expect([chatTool.function.name, responsesTool.name]).toEqual(["query_results", "query_results"])
  })

  describe("handleToolCall (Chat Completions)", () => {
    it("runs the tool with the tool call, and awaits it", async () => {
      const seen: unknown[] = []
      const call = toolCall()
      const message = await new OpenAIShapeMode().handleToolCall(call, async (given) => {
        seen.push(given)
        return "small"
      })
      expect(seen).toEqual([call])
      expect(message).toEqual({ role: "tool", tool_call_id: "call_1", content: "small" })
    })

    it("replaces a large text with its schema, saved under the id of the tool call", async () => {
      const fileSystem = new RecordingFileSystem()
      const message = await new OpenAIShapeMode({ fileSystem }).handleToolCall(toolCall(), () => largeRows)

      const shaped = JSON.parse(message.content as string)
      expect(shaped.schema.type).toBe("array")
      expect(shaped.path).toBe("tool-results/call_1")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("handles a list that holds a single text part, and keeps the rest of the part", async () => {
      const message = await new OpenAIShapeMode().handleToolCall(toolCall(), () => [
        { type: "text", text: largeRows, prompt_cache_breakpoint: { mode: "explicit" } },
      ])
      const [part, ...others] = message.content as OpenAI.Chat.Completions.ChatCompletionContentPartText[]
      expect(others).toEqual([])
      expect(part).toMatchObject({ type: "text", prompt_cache_breakpoint: { mode: "explicit" } })
      expect(JSON.parse(part?.text ?? "").path).toBe("tool-results/call_1")
    })

    it("leaves alone what a schema wouldn't help with", async () => {
      const shapeMode = new OpenAIShapeMode()
      const several = [
        { type: "text", text: largeRows },
        { type: "text", text: largeRows },
      ] as const
      const single = [{ type: "text", text: largeText }] as const
      expect((await shapeMode.handleToolCall(toolCall(), () => largeText)).content).toBe(largeText)
      expect((await shapeMode.handleToolCall(toolCall(), () => [...several])).content).toEqual(several)
      expect((await shapeMode.handleToolCall(toolCall(), () => [...single])).content).toEqual(single)
      expect((await shapeMode.handleToolCall(toolCall(), () => [])).content).toEqual([])
    })

    it("gives a call to a custom tool to the handler", async () => {
      const call: ChatToolCall = { id: "call_1", type: "custom", custom: { name: "run_script", input: "x" } }
      const message = await new OpenAIShapeMode().handleToolCall(call, () => "custom")
      expect(message.content).toBe("custom")
    })

    it("runs a call to the script tool itself, on the stored results", async () => {
      const sandbox = new FakeSandbox(lengthOfCall1)
      const shapeMode = new OpenAIShapeMode({ sandbox })
      await shapeMode.handleToolCall(toolCall(), () => largeRows)

      const message = await shapeMode.handleToolCall(toolCall("run_script", '{"code":"return 1"}'), () => {
        throw new Error("The script tool is not yours to run")
      })
      expect(message).toEqual({ role: "tool", tool_call_id: "call_1", content: "500" })
      expect(sandbox.calls).toEqual([{ code: "return 1" }])
    })

    it("tells the model when the arguments of the script tool are wrong", async () => {
      const sandbox = new FakeSandbox()
      const shapeMode = new OpenAIShapeMode({ sandbox })
      for (const args of ["not json", '{"script":"return 1"}']) {
        const message = await shapeMode.handleToolCall(toolCall("run_script", args), () => "")
        expect(message.content).toContain("Invalid input")
      }
      expect(sandbox.calls).toEqual([])
    })

    it("hands back the very same message when nothing changed, and keeps the fields of one that did", async () => {
      const shapeMode = new OpenAIShapeMode()
      const small: ChatToolMessage = { role: "tool", tool_call_id: "call_1", content: "small" }
      expect(await shapeMode.handleToolMessage(small)).toBe(small)

      const shaped = await shapeMode.handleToolMessage({ role: "tool", tool_call_id: "call_7", content: largeRows })
      expect(shaped).toMatchObject({ role: "tool", tool_call_id: "call_7" })
      expect(JSON.parse(shaped.content as string).path).toBe("tool-results/call_7")
    })
  })

  describe("handleFunctionCall (Responses API)", () => {
    it("runs the tool with the function call, and awaits it", async () => {
      const seen: unknown[] = []
      const call = functionCall()
      const item = await new OpenAIShapeMode().handleFunctionCall(call, async (given) => {
        seen.push(given)
        return "small"
      })
      expect(seen).toEqual([call])
      expect(item).toEqual({ type: "function_call_output", call_id: "call_1", output: "small" })
    })

    it("replaces a large text with its schema, saved under the id of the call", async () => {
      const fileSystem = new RecordingFileSystem()
      const item = await new OpenAIShapeMode({ fileSystem }).handleFunctionCall(functionCall(), () => largeRows)
      expect(JSON.parse(item.output as string).path).toBe("tool-results/call_1")
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
    })

    it("handles a list that holds a single text", async () => {
      const item = await new OpenAIShapeMode().handleFunctionCall(functionCall(), () => [
        { type: "input_text", text: largeRows },
      ])
      const [text] = item.output as InputText[]
      expect(JSON.parse(text?.text ?? "").path).toBe("tool-results/call_1")
    })

    it("saves the files and replaces them with their description", async () => {
      const fileSystem = new RecordingFileSystem()
      const text: InputText = { type: "input_text", text: "Here they are" }
      const item = await new OpenAIShapeMode({ fileSystem }).handleFunctionCall(functionCall(), () => [
        text,
        { type: "input_file", file_data: PDF_URL },
        { type: "input_image", image_url: PNG_URL },
      ])

      const [first, second, third] = item.output as InputText[]
      expect(first).toBe(text)
      expect(JSON.parse(second?.text ?? "")).toMatchObject({
        path: "tool-results/call_1/1",
        mimeType: "application/pdf",
      })
      expect(JSON.parse(third?.text ?? "")).toMatchObject({ path: "tool-results/call_1/2", mimeType: "image/png" })
      expect(second?.type).toBe("input_text")
      expect(fileSystem.data.get("tool-results/call_1/1")).toEqual(Buffer.from([1, 2, 3]))
    })

    it("leaves alone a file it only has a pointer to, and an image when images are not stored", async () => {
      const pointer: FunctionOutput = [{ type: "input_image", image_url: "https://example.com/a.png" }]
      const image: FunctionOutput = [{ type: "input_image", image_url: PNG_URL }]
      const shapeMode = new OpenAIShapeMode({ storeImages: false })
      expect((await shapeMode.handleFunctionCall(functionCall(), () => pointer)).output).toBe(pointer)
      expect((await shapeMode.handleFunctionCall(functionCall(), () => image)).output).toBe(image)
    })

    it("runs a call to the script tool itself, on the stored results", async () => {
      const sandbox = new FakeSandbox(lengthOfCall1)
      const shapeMode = new OpenAIShapeMode({ sandbox })
      await shapeMode.handleFunctionCall(functionCall(), () => largeRows)

      const item = await shapeMode.handleFunctionCall(functionCall("run_script", '{"code":"return 1"}'), () => {
        throw new Error("The script tool is not yours to run")
      })
      expect(item).toEqual({ type: "function_call_output", call_id: "call_1", output: "500" })
    })

    it("tells the model when the arguments of the script tool are wrong", async () => {
      const item = await new OpenAIShapeMode().handleFunctionCall(functionCall("run_script", "{"), () => "")
      expect(item.output).toContain("Invalid input")
    })

    it("hands back the very same output when nothing changed, or when it has no call id", async () => {
      const shapeMode = new OpenAIShapeMode()
      const small: FunctionCallOutput = { type: "function_call_output", call_id: "call_1", output: "small" }
      const nameless: FunctionCallOutput = { type: "function_call_output", output: largeRows }
      expect(await shapeMode.handleFunctionCallOutput(small)).toBe(small)
      expect(await shapeMode.handleFunctionCallOutput(nameless)).toBe(nameless)
    })
  })

  describe("scope", () => {
    it("keeps the files of each scope apart, on the same file system", async () => {
      const fileSystem = new RecordingFileSystem()
      const shapeMode = new OpenAIShapeMode({ fileSystem, sandbox: new FakeSandbox(lengthOfCall1) })
      const first = shapeMode.scope("a")
      const second = shapeMode.scope("b")

      await first.handleToolCall(toolCall(), () => largeRows)
      expect([...fileSystem.data.keys()]).toEqual(["tool-results/a/call_1"])
      expect(first.chatTool).toEqual(shapeMode.chatTool)

      const script = toolCall("run_script", '{"code":"x"}')
      expect((await first.handleToolCall(script, () => "")).content).toBe("500")
      expect((await second.handleToolCall(script, () => "")).content).toContain("Script failed")
    })
  })
})
