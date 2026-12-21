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
import { FakeSandbox, largeCustomers, largeRows, largeText, RecordingStore } from "../fixtures.js"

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

/** Shapes a large result through the middleware and returns the id the model would receive. */
async function shapeThrough(middleware: Middleware, content: string = largeRows): Promise<string> {
  const shaped = (await wrap(middleware, toolMessage({ content }))) as ToolMessage
  return JSON.parse(shaped.content as string).id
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
      const store = new RecordingStore()
      const result = await wrap(shapeModeMiddleware({ store }), toolMessage())

      expect(result).toBeInstanceOf(ToolMessage)
      const shaped = JSON.parse((result as ToolMessage).content as string)
      expect(shaped.schema.type).toBe("array")
      expect(store.data.get(shaped.id)).toBe(largeRows)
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

    it("returns results with no status untouched", async () => {
      const original = new ToolMessage({ content: largeRows, tool_call_id: "call_1" })
      await expect(wrap(shapeModeMiddleware(), original)).resolves.toBe(original)
    })

    describe("content-block results", () => {
      it("shapes a list holding a single piece of text, and keeps it a list", async () => {
        const store = new RecordingStore()
        const original = toolMessage({ content: [{ type: "text", text: largeRows }] })
        const result = (await wrap(shapeModeMiddleware({ store }), original)) as ToolMessage

        expect(result).not.toBe(original)
        expect(result.content).toEqual([{ type: "text", text: expect.any(String) }])
        const [block] = result.content as { type: "text"; text: string }[]
        const shaped = JSON.parse(block?.text ?? "")
        expect(shaped.schema.type).toBe("array")
        expect(store.data.get(shaped.id)).toBe(largeRows)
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
        const store = new RecordingStore()
        const original = toolMessage({ content: content as never })
        await expect(wrap(shapeModeMiddleware({ store }), original)).resolves.toBe(original)
        expect(store.data.size).toBe(0)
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
        const store = new RecordingStore()
        const original = toolMessage({ name: "run_script" })
        await expect(wrap(shapeModeMiddleware({ store }), original, "run_script")).resolves.toBe(original)
        expect(store.data.size).toBe(0)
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
      let id = ""
      const sandbox = new FakeSandbox(async (getData) => ((await getData(id)) as unknown[]).length)
      const middleware = shapeModeMiddleware({ sandbox })
      id = await shapeThrough(middleware)

      await expect(runScriptTool(middleware).invoke({ code: "return rows.length" })).resolves.toBe("500")
      expect(sandbox.calls[0]?.code).toBe("return rows.length")
    })

    it("lets one script combine two results", async () => {
      const ids = { rows: "", customers: "" }
      const sandbox = new FakeSandbox(async (getData) => {
        const rows = (await getData(ids.rows)) as unknown[]
        const customers = (await getData(ids.customers)) as unknown[]
        return rows.length + customers.length
      })
      const middleware = shapeModeMiddleware({ sandbox })
      ids.rows = await shapeThrough(middleware, largeRows)
      ids.customers = await shapeThrough(middleware, largeCustomers)

      await expect(runScriptTool(middleware).invoke({ code: "" })).resolves.toBe("800")
    })

    it("tells the model when an id is unknown", async () => {
      const sandbox = new FakeSandbox(async (getData) => getData("nope"))
      const middleware = shapeModeMiddleware({ sandbox })
      await expect(runScriptTool(middleware).invoke({ code: "" })).resolves.toContain('No stored result with id "nope"')
    })

    it("rejects input that does not match the schema", async () => {
      const middleware = shapeModeMiddleware({ sandbox: new FakeSandbox() })
      await expect(runScriptTool(middleware).invoke({})).rejects.toThrow()
    })

    it("keeps separate stores for separate middlewares", async () => {
      const id = await shapeThrough(shapeModeMiddleware())
      const sandbox = new FakeSandbox(async (getData) => getData(id))
      const other = shapeModeMiddleware({ sandbox })

      await expect(runScriptTool(other).invoke({ code: "" })).resolves.toContain("No stored result")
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
          const { id } = JSON.parse(messages.at(-1)?.content as string)
          const code = `return (await get_data("${id}")).length`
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
