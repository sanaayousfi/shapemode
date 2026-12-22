import type { BaseMessage } from "@langchain/core/messages"
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages"
import type { ChatResult } from "@langchain/core/outputs"
import { tool } from "@langchain/core/tools"
import { FakeListChatModel } from "@langchain/core/utils/testing"
import { Command } from "@langchain/langgraph"
import { createAgent } from "langchain"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import * as entry from "../../src/langchain/index.js"
import { shapeModeMiddleware } from "../../src/langchain/shapeModeMiddleware.js"
import { FakeSandbox, FixedSandbox, largeCustomers, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

type Middleware = ReturnType<typeof shapeModeMiddleware>
type Result = ToolMessage | Command
type ToolMessageFields = Partial<Exclude<ConstructorParameters<typeof ToolMessage>[0], string>>

/** Runs the middleware's tool-call hook around a tool named `name` that returns `result`. */
async function wrap(middleware: Middleware, result: Result, name: string = "search"): Promise<Result> {
  const hook = middleware.wrapToolCall
  if (!hook) {
    throw new Error("The middleware has no wrapToolCall hook")
  }
  return hook({ toolCall: { id: "call_1", name, args: {} } } as never, async (): Promise<Result> => result)
}

function toolMessage(fields: ToolMessageFields = {}): ToolMessage {
  return new ToolMessage({ content: largeRows, tool_call_id: "call_1", name: "search", status: "success", ...fields })
}

/** The script tool the middleware registers, typed so tests can call it. */
function runScriptTool(middleware: Middleware): { invoke(input: unknown): Promise<unknown> } {
  const [registered] = middleware.tools ?? []
  if (!registered || !("invoke" in registered)) {
    throw new Error("The middleware did not register a callable tool")
  }
  return registered as { invoke(input: unknown): Promise<unknown> }
}

/**
 * Where a file is in the file system the middleware was given. The model knows `tool-results/call_1`;
 * underneath, the files of calls that belong to no thread are kept in a directory of their own.
 */
function underneath(path: string): string {
  return path.replace("tool-results/", "tool-results/no-thread/")
}

/** Shapes a large result through the middleware, as the answer to the tool call with this id. */
async function shapeThrough(
  middleware: Middleware,
  toolCallId: string = "call_1",
  content: string = largeRows,
): Promise<void> {
  const shaped = (await wrap(middleware, toolMessage({ content, tool_call_id: toolCallId }))) as ToolMessage
  expect(JSON.parse(shaped.content as string).path).toBe(`tool-results/${toolCallId}`)
}

/** A middleware whose sandbox is a fake one. */
function withFakeSandbox(script?: ConstructorParameters<typeof FakeSandbox>[0]): {
  middleware: Middleware
  sandbox: FakeSandbox
} {
  const fileSystem = new RecordingFileSystem()
  const sandbox = new FakeSandbox(script)
  return { middleware: shapeModeMiddleware({ fileSystem, sandbox }), sandbox }
}

describe("shapeModeMiddleware", () => {
  it("is exported from the langchain entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["shapeModeMiddleware"])
    expect(entry.shapeModeMiddleware).toBe(shapeModeMiddleware)
  })

  it("has a name and registers the run_script tool", () => {
    const middleware = shapeModeMiddleware()
    expect(middleware.name).toBe("ShapeModeMiddleware")
    expect(middleware.tools?.map((t) => t.name)).toEqual(["run_script"])
  })

  it("registers the tool under a custom name", () => {
    const middleware = shapeModeMiddleware({ toolName: "query_results" })
    expect(middleware.tools?.map((t) => t.name)).toEqual(["query_results"])
  })

  describe("wrapToolCall", () => {
    it("always calls the original tool, with the original request", async () => {
      const middleware = shapeModeMiddleware()
      const request = { toolCall: { id: "call_1", name: "search", args: { q: "x" } } }
      const seen: unknown[] = []
      await middleware.wrapToolCall?.(request as never, async (r): Promise<Result> => {
        seen.push(r)
        return toolMessage()
      })
      expect(seen).toEqual([request])
    })

    it("replaces a large successful result with its schema", async () => {
      const fileSystem = new RecordingFileSystem()
      const result = await wrap(shapeModeMiddleware({ fileSystem }), toolMessage())

      expect(result).toBeInstanceOf(ToolMessage)
      const shaped = JSON.parse((result as ToolMessage).content as string)
      expect(shaped.schema.type).toBe("array")
      expect(fileSystem.data.get(underneath(shaped.path))).toBe(largeRows)
    })

    it("saves the result under the id of the tool call it answers", async () => {
      const fileSystem = new RecordingFileSystem()
      const result = await wrap(shapeModeMiddleware({ fileSystem }), toolMessage({ tool_call_id: "call_42" }))

      expect(JSON.parse((result as ToolMessage).content as string).path).toBe("tool-results/call_42")
      expect([...fileSystem.data.keys()]).toEqual(["tool-results/no-thread/call_42"])
    })

    it("keeps every other field of the message", async () => {
      const original = toolMessage({
        id: "msg_1",
        artifact: { raw: true },
        metadata: { m: 1 },
        response_metadata: { r: 1 },
        additional_kwargs: { extra: "kept" },
      })
      const result = (await wrap(shapeModeMiddleware(), original)) as ToolMessage

      expect(result).not.toBe(original)
      expect(result.tool_call_id).toBe("call_1")
      expect(result.name).toBe("search")
      expect(result.id).toBe("msg_1")
      expect(result.status).toBe("success")
      expect(result.artifact).toEqual({ raw: true })
      expect(result.metadata).toEqual({ m: 1 })
      expect(result.response_metadata).toEqual({ r: 1 })
      expect(result.additional_kwargs).toEqual({ extra: "kept" })
    })

    it("does not touch the original message", async () => {
      const original = toolMessage()
      await wrap(shapeModeMiddleware(), original)
      expect(original.content).toBe(largeRows)
    })

    it("returns a small result untouched", async () => {
      const original = toolMessage({ content: "small" })
      await expect(wrap(shapeModeMiddleware(), original)).resolves.toBe(original)
    })

    it("returns large plain text untouched", async () => {
      const original = toolMessage({ content: largeText })
      await expect(wrap(shapeModeMiddleware(), original)).resolves.toBe(original)
    })

    it("returns the result untouched when shaping fails", async () => {
      const original = toolMessage()
      const middleware = shapeModeMiddleware({
        estimateTokens: (): number => {
          throw new Error("counter down")
        },
      })
      await expect(wrap(middleware, original)).resolves.toBe(original)
    })

    it("returns error results untouched", async () => {
      const original = toolMessage({ status: "error" })
      await expect(wrap(shapeModeMiddleware(), original)).resolves.toBe(original)
    })

    it("shapes a result with no status: a tool that builds its own message leaves it out", async () => {
      const original = new ToolMessage({ content: largeRows, tool_call_id: "call_1" })
      const result = (await wrap(shapeModeMiddleware(), original)) as ToolMessage
      expect(JSON.parse(result.content as string).path).toBe("tool-results/call_1")
    })

    describe("content-block results", () => {
      it("shapes a list holding a single piece of text, and keeps it a list", async () => {
        const fileSystem = new RecordingFileSystem()
        const original = toolMessage({ content: [{ type: "text", text: largeRows }] })
        const result = (await wrap(shapeModeMiddleware({ fileSystem }), original)) as ToolMessage

        expect(result).not.toBe(original)
        expect(result.content).toEqual([{ type: "text", text: expect.any(String) }])
        const [block] = result.content as { type: "text"; text: string }[]
        const shaped = JSON.parse(block?.text ?? "")
        expect(shaped.schema.type).toBe("array")
        expect(fileSystem.data.get(underneath(shaped.path))).toBe(largeRows)
      })

      it("keeps the other fields of the text block", async () => {
        const original = toolMessage({ content: [{ type: "text", text: largeRows, annotations: [{ note: 1 }] }] })
        const result = (await wrap(shapeModeMiddleware(), original)) as ToolMessage

        expect(result.content).toEqual([{ type: "text", text: expect.any(String), annotations: [{ note: 1 }] }])
      })

      it("does not touch the original block", async () => {
        const block = { type: "text" as const, text: largeRows }
        await wrap(shapeModeMiddleware(), toolMessage({ content: [block] }))
        expect(block.text).toBe(largeRows)
      })

      it("returns a small single-text list untouched", async () => {
        const original = toolMessage({ content: [{ type: "text", text: "small" }] })
        await expect(wrap(shapeModeMiddleware(), original)).resolves.toBe(original)
      })

      it.each([
        ["an empty list", []],
        [
          "several pieces of text",
          [
            { type: "text", text: largeRows },
            { type: "text", text: largeRows },
          ],
        ],
        [
          "text with an image",
          [
            { type: "text", text: largeRows },
            { type: "image_url", image_url: "https://example.com/chart.png" },
          ],
        ],
        ["a single image", [{ type: "image_url", image_url: "https://example.com/chart.png" }]],
        ["a text block with no text", [{ type: "text" }]],
      ])("returns %s untouched", async (_label, content) => {
        const fileSystem = new RecordingFileSystem()
        const original = toolMessage({ content: content as never })
        await expect(wrap(shapeModeMiddleware({ fileSystem }), original)).resolves.toBe(original)
        expect(fileSystem.data.size).toBe(0)
      })
    })

    describe("files", () => {
      const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255])
      const base64 = "iVBORw0KGgoA/w=="

      /** Runs a tool that answers with these pieces through a middleware, and gives back what was stored. */
      const through = async (
        content: unknown,
      ): Promise<{ result: ToolMessage; original: ToolMessage; fileSystem: RecordingFileSystem }> => {
        const fileSystem = new RecordingFileSystem()
        const original = toolMessage({ content: content as never })
        const result = (await wrap(shapeModeMiddleware({ fileSystem }), original)) as ToolMessage
        return { result, original, fileSystem }
      }
      const described = (block: unknown): Record<string, unknown> => {
        expect(block).toMatchObject({ type: "text", text: expect.any(String) })
        return JSON.parse((block as { text: string }).text)
      }

      it.each([
        [
          "an image in the older format",
          { type: "image", source_type: "base64", data: base64, mime_type: "image/png" },
        ],
        ["an image in the newer format", { type: "image", data: base64, mimeType: "image/png" }],
        ["an image given as bytes", { type: "image", data: png, mimeType: "image/png" }],
        ["a file", { type: "file", data: base64, mimeType: "image/png" }],
        ["audio", { type: "audio", data: base64, mimeType: "image/png" }],
        ["a video", { type: "video", data: base64, mimeType: "image/png" }],
      ])("saves %s and gives the model its path, type and size", async (_label, block) => {
        const { result, fileSystem } = await through([block])
        expect(result.content).toHaveLength(1)
        expect(described((result.content as unknown[])[0])).toEqual({
          path: "tool-results/call_1",
          mimeType: "image/png",
          size: 10,
          hint: expect.stringContaining("run_script"),
        })
        await expect(fileSystem.readFile(underneath("tool-results/call_1"))).resolves.toEqual(png)
      })

      it.each([
        [
          "in the older format",
          { type: "file", source_type: "text", text: "id,total\n1,20", mime_type: "text/csv" },
          "text/csv",
        ],
        ["in the newer format", { type: "text-plain", text: "id,total\n1,20", mimeType: "text/csv" }, "text/csv"],
        ["with no type given", { type: "text-plain", text: "id,total\n1,20" }, "text/plain"],
      ])("saves a file given as text, %s", async (_label, block, mimeType) => {
        const { result, fileSystem } = await through([block])
        expect(described((result.content as unknown[])[0])).toMatchObject({ mimeType, size: 13 })
        expect(fileSystem.data.get(underneath("tool-results/call_1"))).toEqual(
          new TextEncoder().encode("id,total\n1,20"),
        )
      })

      it.each([
        [
          "an image in Anthropic's format",
          { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
          "image/png",
        ],
        [
          "a document in Anthropic's format",
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } },
          "application/pdf",
        ],
        [
          "an image in OpenAI's format",
          { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } },
          "image/png",
        ],
        [
          "an image in OpenAI's format, the short way",
          { type: "image_url", image_url: `data:image/png;base64,${base64}` },
          "image/png",
        ],
        [
          "a file in OpenAI's format",
          { type: "file", file: { filename: "a.pdf", file_data: `data:application/pdf;base64,${base64}` } },
          "application/pdf",
        ],
      ])("saves %s, as a tool written for that provider returns it", async (_label, block, mimeType) => {
        const { result, fileSystem } = await through([block])
        expect(described((result.content as unknown[])[0])).toMatchObject({
          path: "tool-results/call_1",
          mimeType,
          size: 10,
        })
        await expect(fileSystem.readFile(underneath("tool-results/call_1"))).resolves.toEqual(png)
      })

      it("leaves a provider's image in the result when images are not stored", async () => {
        const fileSystem = new RecordingFileSystem()
        const middleware = shapeModeMiddleware({ fileSystem, storeImages: false })
        for (const block of [
          { type: "image", source: { type: "base64", data: base64 } },
          { type: "image_url", image_url: { url: `data:;base64,${base64}` } },
        ]) {
          const original = toolMessage({ content: [block] as never })
          await expect(wrap(middleware, original)).resolves.toBe(original)
        }
        expect(fileSystem.data.size).toBe(0)
      })

      it("saves a file whose type the tool didn't give", async () => {
        const { result } = await through([{ type: "file", data: base64 }])
        expect(Object.keys(described((result.content as unknown[])[0]))).toEqual(["path", "size", "hint"])
      })

      it("does not take a type that is not a string", async () => {
        const { result } = await through([{ type: "file", data: base64, mimeType: 42, mime_type: "image/png" }])
        expect(described((result.content as unknown[])[0]).mimeType).toBeUndefined()
      })

      it("saves a small file too, where a small text is left alone", async () => {
        const { result, fileSystem } = await through([{ type: "file", data: "AQ==", mimeType: "application/pdf" }])
        expect(described((result.content as unknown[])[0])).toMatchObject({ size: 1 })
        expect(fileSystem.data.size).toBe(1)
      })

      it("saves several files under the id of the call, numbered, and leaves the other pieces where they were", async () => {
        const text = { type: "text", text: "Two charts:" }
        const link = { type: "image", url: "https://example.com/chart.png" }
        const { result, fileSystem } = await through([
          text,
          { type: "image", data: base64, mimeType: "image/png" },
          link,
          { type: "file", data: "AQID", mimeType: "application/pdf" },
        ])
        const content = result.content as unknown[]
        expect(content).toHaveLength(4)
        expect(content[0]).toBe(text)
        expect(described(content[1])).toMatchObject({ path: "tool-results/call_1/1", mimeType: "image/png", size: 10 })
        expect(content[2]).toBe(link)
        expect(described(content[3])).toMatchObject({
          path: "tool-results/call_1/2",
          mimeType: "application/pdf",
          size: 3,
        })
        expect([...fileSystem.data.keys()]).toEqual([
          "tool-results/no-thread/call_1/1",
          "tool-results/no-thread/call_1/2",
        ])
      })

      it("leaves a large text alone when it comes with a file: only the file is replaced", async () => {
        const { result, fileSystem } = await through([
          { type: "text", text: largeRows },
          { type: "image", data: base64, mimeType: "image/png" },
        ])
        const content = result.content as unknown[]
        expect(content[0]).toEqual({ type: "text", text: largeRows })
        expect(described(content[1])).toMatchObject({ path: "tool-results/call_1" })
        expect([...fileSystem.data.keys()]).toEqual(["tool-results/no-thread/call_1"])
      })

      it("keeps every other field of the message, and does not touch the original", async () => {
        const fileSystem = new RecordingFileSystem()
        const block = { type: "image", data: base64, mimeType: "image/png" }
        const original = toolMessage({
          content: [block] as never,
          id: "msg_1",
          artifact: { raw: true },
          additional_kwargs: { a: 1 },
          response_metadata: { b: 2 },
        })
        const result = (await wrap(shapeModeMiddleware({ fileSystem }), original)) as ToolMessage
        expect(result).not.toBe(original)
        expect(result).toMatchObject({
          tool_call_id: "call_1",
          name: "search",
          status: "success",
          id: "msg_1",
          artifact: { raw: true },
          additional_kwargs: { a: 1 },
          response_metadata: { b: 2 },
        })
        expect(original.content).toEqual([block])
      })

      it.each([
        ["a link to an image", [{ type: "image", url: "https://example.com/chart.png" }]],
        ["a file kept by a provider", [{ type: "file", fileId: "file_123" }]],
        ["a file in the older format, given by its id", [{ type: "file", source_type: "id", id: "file_123" }]],
        ["an image with text where the data should be", [{ type: "image", text: "not a file" }]],
        [
          "an image Anthropic is given a link to",
          [{ type: "image", source: { type: "url", url: "https://e.com/a.png" } }],
        ],
        ["a file OpenAI keeps", [{ type: "file", file: { file_id: "file_123" } }]],
        ["a piece with no type", [{ data: base64 }]],
        ["a piece whose type is not a string", [{ type: 1, data: base64 }]],
        ["a piece of another type that holds data", [{ type: "tool_use", data: base64 }]],
      ])("returns %s untouched: there's no content to save", async (_label, content) => {
        const { result, original, fileSystem } = await through(content)
        expect(result).toBe(original)
        expect(fileSystem.data.size).toBe(0)
      })

      it("returns the result untouched when the file can't be saved", async () => {
        const fileSystem = Object.assign(new RecordingFileSystem(), {
          writeFile: async (): Promise<void> => {
            throw new Error("disk full")
          },
        })
        const original = toolMessage({ content: [{ type: "image", data: base64, mimeType: "image/png" }] as never })
        await expect(wrap(shapeModeMiddleware({ fileSystem }), original)).resolves.toBe(original)
      })

      it("keeps a file it couldn't save in the result, next to the description of the one it saved", async () => {
        const fileSystem = new RecordingFileSystem()
        const write = fileSystem.writeFile.bind(fileSystem)
        fileSystem.writeFile = async (path: string, content: string | Uint8Array): Promise<void> => {
          if (path.endsWith("/1")) {
            throw new Error("disk full")
          }
          await write(path, content)
        }
        const first = { type: "image", data: base64, mimeType: "image/png" }
        const original = toolMessage({ content: [first, { type: "file", data: "AQID" }] as never })
        const result = (await wrap(shapeModeMiddleware({ fileSystem }), original)) as ToolMessage
        const content = result.content as unknown[]
        expect(content[0]).toBe(first)
        expect(described(content[1])).toMatchObject({ path: "tool-results/call_1/2", size: 3 })
      })

      it("leaves files in a failed result, and in the output of the script tool, alone", async () => {
        const fileSystem = new RecordingFileSystem()
        const middleware = shapeModeMiddleware({ fileSystem })
        const content = [{ type: "image", data: base64, mimeType: "image/png" }] as never
        const failed = toolMessage({ content, status: "error" })
        await expect(wrap(middleware, failed)).resolves.toBe(failed)
        const fromScript = toolMessage({ content })
        await expect(wrap(middleware, fromScript, "run_script")).resolves.toBe(fromScript)
        expect(fileSystem.data.size).toBe(0)
      })

      describe("when images are left in the result", () => {
        const image = { type: "image", data: base64, mimeType: "image/png" }
        const pdf = { type: "file", data: "AQID", mimeType: "application/pdf" }
        const wrapWithout = async (
          content: unknown,
        ): Promise<{ result: ToolMessage; original: ToolMessage; fileSystem: RecordingFileSystem }> => {
          const fileSystem = new RecordingFileSystem()
          const original = toolMessage({ content: content as never })
          const result = (await wrap(shapeModeMiddleware({ fileSystem, storeImages: false }), original)) as ToolMessage
          return { result, original, fileSystem }
        }

        it.each([
          ["with its format", image],
          ["in the older format", { type: "image", source_type: "base64", data: base64, mime_type: "image/jpeg" }],
          ["without its format", { type: "image", data: base64 }],
          ["given as a file", { type: "file", data: base64, mimeType: "image/webp" }],
        ])("returns a result holding an image %s untouched", async (_label, block) => {
          const { result, original, fileSystem } = await wrapWithout([block])
          expect(result).toBe(original)
          expect(fileSystem.data.size).toBe(0)
        })

        it("still saves the other files, and leaves the image where it was", async () => {
          const { result, fileSystem } = await wrapWithout([image, pdf])
          const content = result.content as unknown[]
          expect(content[0]).toBe(image)
          expect(described(content[1])).toMatchObject({ path: "tool-results/call_1/2", mimeType: "application/pdf" })
          expect([...fileSystem.data.keys()]).toEqual(["tool-results/no-thread/call_1/2"])
        })
      })

      it("says an image is an image when the tool didn't give its format", async () => {
        const { result } = await through([{ type: "image", data: base64 }])
        expect(described((result.content as unknown[])[0])).toMatchObject({ mimeType: "image/*" })
      })

      it("lets the script tool of the same middleware read the file", async () => {
        const middleware = shapeModeMiddleware()
        await wrap(middleware, toolMessage({ content: [{ type: "image", data: png, mimeType: "image/png" }] as never }))
        const code = 'return await fs.readFile("tool-results/call_1", "base64")'
        await expect(runScriptTool(middleware).invoke({ code })).resolves.toBe(base64)
      })
    })

    it("returns a Command untouched", async () => {
      const command = new Command({ update: {} })
      await expect(wrap(shapeModeMiddleware(), command)).resolves.toBe(command)
    })

    it("lets an error thrown by the original tool through", async () => {
      const middleware = shapeModeMiddleware()
      const failing = middleware.wrapToolCall?.(
        { toolCall: { id: "call_1", name: "search", args: {} } } as never,
        async (): Promise<Result> => {
          throw new Error("tool failed")
        },
      )
      await expect(failing).rejects.toThrow("tool failed")
    })

    describe("output of the script tool", () => {
      it("is never replaced by a schema, however large", async () => {
        const fileSystem = new RecordingFileSystem()
        const original = toolMessage({ name: "run_script" })
        await expect(wrap(shapeModeMiddleware({ fileSystem }), original, "run_script")).resolves.toBe(original)
        expect(fileSystem.data.size).toBe(0)
      })

      it("is recognised under a custom tool name", async () => {
        const middleware = shapeModeMiddleware({ toolName: "query_results" })
        const original = toolMessage({ name: "query_results" })
        await expect(wrap(middleware, original, "query_results")).resolves.toBe(original)
      })

      it("leaves a user tool named run_script alone only when that is the configured name", async () => {
        const middleware = shapeModeMiddleware({ toolName: "query_results" })
        const result = await wrap(middleware, toolMessage({ name: "run_script" }), "run_script")
        expect((result as ToolMessage).content).not.toBe(largeRows)
      })
    })
  })

  describe("script tool", () => {
    it("runs a script against a result the same middleware shaped", async () => {
      const { middleware, sandbox } = withFakeSandbox(
        async (getData) => ((await getData("call_1")) as unknown[]).length,
      )
      await shapeThrough(middleware)

      await expect(runScriptTool(middleware).invoke({ code: "return rows.length" })).resolves.toBe("500")
      expect(sandbox.calls[0]?.code).toBe("return rows.length")
    })

    it("lets one script combine two results", async () => {
      const { middleware } = withFakeSandbox(async (getData) => {
        const rows = (await getData("call_1")) as unknown[]
        const customers = (await getData("call_2")) as unknown[]
        return rows.length + customers.length
      })
      await shapeThrough(middleware, "call_1", largeRows)
      await shapeThrough(middleware, "call_2", largeCustomers)

      await expect(runScriptTool(middleware).invoke({ code: "" })).resolves.toBe("1000")
    })

    it("tells the model when an id is unknown", async () => {
      const { middleware } = withFakeSandbox(async (getData) => getData("nope"))
      await expect(runScriptTool(middleware).invoke({ code: "" })).resolves.toContain(
        "No such file: tool-results/nope.",
      )
    })

    it("answers with a sentence when the script returned nothing and printed nothing", async () => {
      const sandbox = new FixedSandbox({ ok: true, result: undefined, logs: [] })
      await expect(runScriptTool(shapeModeMiddleware({ sandbox })).invoke({ code: "" })).resolves.toBe(
        "The script finished without returning a value. Use `return` to get a result back.",
      )
    })

    it("rejects input that does not match the schema", async () => {
      const { middleware } = withFakeSandbox()
      await expect(runScriptTool(middleware).invoke({})).rejects.toThrow()
    })

    it("keeps separate file systems for separate middlewares", async () => {
      await shapeThrough(shapeModeMiddleware())
      const { middleware: other } = withFakeSandbox(async (getData) => getData("call_1"))

      await expect(runScriptTool(other).invoke({ code: "" })).resolves.toContain("No such file")
    })
  })

  describe("inside an agent", () => {
    /**
     * A model that follows a script: call `search`, then call `run_script` with code that reads
     * the id it was given, then answer. It records every message list it was sent.
     */
    class ScriptedModel extends FakeListChatModel {
      public readonly seen: BaseMessage[][] = []

      public override bindTools(): this {
        return this
      }

      public override async _generate(messages: BaseMessage[]): Promise<ChatResult> {
        this.seen.push(messages)
        const turn = this.seen.length
        let message = new AIMessage("There are 500 invoices.")
        if (turn === 1) {
          message = new AIMessage({ content: "", tool_calls: [{ id: "call_1", name: "search", args: {} }] })
        }
        if (turn === 2) {
          const { path } = JSON.parse(messages.at(-1)?.content as string)
          const code = `return JSON.parse(await fs.readFile("${path}")).length`
          message = new AIMessage({ content: "", tool_calls: [{ id: "call_2", name: "run_script", args: { code } }] })
        }
        return { generations: [{ text: "", message }] }
      }
    }

    it("gives the model the schema, then the output of a real script, and never the raw data", async () => {
      const model = new ScriptedModel({ responses: [] })
      const search = tool(async (): Promise<string> => largeRows, {
        name: "search",
        description: "Search",
        schema: z.object({}),
      })
      const agent = createAgent({ model, tools: [search], middleware: [shapeModeMiddleware()] })

      const { messages } = await agent.invoke({ messages: [new HumanMessage("How many invoices?")] })

      const toolMessages = messages.filter((m) => ToolMessage.isInstance(m))
      expect(toolMessages.map((m) => m.name)).toEqual(["search", "run_script"])
      expect(JSON.parse(toolMessages[0]?.content as string).schema.type).toBe("array")
      expect(toolMessages[1]?.content).toBe("500")
      expect(messages.at(-1)?.content).toBe("There are 500 invoices.")

      // The model never saw the raw rows.
      expect(JSON.stringify(model.seen)).not.toContain("inv_499")
    })
  })
})

describe("shapeModeMiddleware, one conversation next to another", () => {
  const listResults = { code: 'return await fs.readdir("tool-results")' }

  /** Shapes a large result as the answer to a tool call made in this thread. */
  async function shapeIn(middleware: Middleware, threadId: string | undefined, toolCallId: string): Promise<void> {
    const request = {
      toolCall: { id: toolCallId, name: "search", args: {} },
      runtime: { configurable: { thread_id: threadId } },
    }
    const result = toolMessage({ tool_call_id: toolCallId })
    await middleware.wrapToolCall?.(request as never, async (): Promise<Result> => result)
  }

  /** Runs a script as the model of this thread would. */
  function runIn(middleware: Middleware, threadId: string | undefined): Promise<unknown> {
    const scriptTool = runScriptTool(middleware) as { invoke(input: unknown, config: unknown): Promise<unknown> }
    return scriptTool.invoke(listResults, { configurable: { thread_id: threadId } })
  }

  it("keeps the files of a thread out of reach of the scripts of another", async () => {
    const middleware = shapeModeMiddleware()
    await shapeIn(middleware, "thread_a", "call_a")
    await shapeIn(middleware, "thread_b", "call_b")

    await expect(runIn(middleware, "thread_a")).resolves.toBe('["call_a"]')
    await expect(runIn(middleware, "thread_b")).resolves.toBe('["call_b"]')
    await expect(runIn(middleware, "thread_c")).resolves.toBe("[]")
  })

  it("keeps calls that belong to no thread together, apart from the threads", async () => {
    const middleware = shapeModeMiddleware()
    await shapeIn(middleware, undefined, "call_1")
    await shapeIn(middleware, "thread_a", "call_a")

    await expect(runIn(middleware, undefined)).resolves.toBe('["call_1"]')
    await expect(runScriptTool(middleware).invoke(listResults)).resolves.toBe('["call_1"]')
  })

  it("keeps threads apart in a file system it was given, each in a directory of its own", async () => {
    const fileSystem = new RecordingFileSystem()
    const middleware = shapeModeMiddleware({ fileSystem })
    await shapeIn(middleware, "thread_a", "call_a")
    await shapeIn(middleware, "Thread A/../b", "call_b")

    await expect(runIn(middleware, "thread_a")).resolves.toBe('["call_a"]')
    await expect(runIn(middleware, "Thread A/../b")).resolves.toBe('["call_b"]')
    await expect(runIn(middleware, "thread_b")).resolves.toBe("[]")
    expect([...fileSystem.data.keys()]).toEqual([
      "tool-results/thread-thread_a/call_a",
      `tool-results/thread.${Buffer.from("Thread A/../b").toString("hex")}/call_b`,
    ])
  })

  it("tells the model the path it knows when a file is missing, not the one underneath", async () => {
    const code = 'return await fs.readFile("tool-results/call_9", "utf8")'
    const scriptTool = runScriptTool(shapeModeMiddleware()) as {
      invoke(input: unknown, config: unknown): Promise<unknown>
    }
    await expect(scriptTool.invoke({ code }, { configurable: { thread_id: "thread_a" } })).resolves.toBe(
      "Script failed (runtime, line 1): No such file: tool-results/call_9. It may have expired: call the original tool again.",
    )
  })
})
