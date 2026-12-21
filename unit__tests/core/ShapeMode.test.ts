import { describe, expect, it, vi } from "vitest"
import { ShapeMode } from "../../src/core/ShapeMode.js"
import {
  FakeSandbox,
  FixedSandbox,
  largeCustomers,
  largeRows,
  largeText,
  largeUniqueKeys,
  RecordingStore,
} from "../fixtures.js"

const rowsSchema = {
  type: "array",
  items: {
    type: "object",
    properties: { id: { type: "string" }, status: { type: "string" }, amount: { type: "integer" } },
    required: ["id", "status", "amount"],
  },
}

/** Shapes a large result and returns the id it was stored under. */
async function shape(shapeMode: ShapeMode, value: string = largeRows): Promise<string> {
  const outcome = await shapeMode.handleToolResult(value)
  if (!outcome.shaped) {
    throw new Error(`Expected the result to be shaped, got "${outcome.reason}"`)
  }
  return outcome.id
}

describe("ShapeMode.handleToolResult", () => {
  describe("small results", () => {
    it("returns a result below the threshold unchanged", async () => {
      const store = new RecordingStore()
      const outcome = await new ShapeMode({ store }).handleToolResult('{"a":1}')
      expect(outcome).toEqual({ shaped: false, content: '{"a":1}', reason: "below_threshold" })
      expect(store.data.size).toBe(0)
    })

    it("returns a result exactly at the threshold unchanged", async () => {
      const shapeMode = new ShapeMode({ threshold: 10, estimateTokens: (): number => 10 })
      await expect(shapeMode.handleToolResult(largeRows)).resolves.toEqual({
        shaped: false,
        content: largeRows,
        reason: "below_threshold",
      })
    })

    it("shapes a result one token above the threshold", async () => {
      const shapeMode = new ShapeMode({ threshold: 10, estimateTokens: (): number => 11 })
      await expect(shapeMode.handleToolResult(largeRows)).resolves.toMatchObject({ shaped: true })
    })

    it("returns an empty string unchanged", async () => {
      await expect(new ShapeMode().handleToolResult("")).resolves.toEqual({
        shaped: false,
        content: "",
        reason: "below_threshold",
      })
    })
  })

  describe("results that are not a JSON object or array", () => {
    it.each([
      ["plain text", largeText],
      ["broken JSON", `${largeRows.slice(0, -1)}`],
      ["a JSON string", JSON.stringify(largeText)],
      ["a JSON number", "1".repeat(9000)],
      ["JSON null", "null"],
    ])("returns %s unchanged and stores nothing", async (_label, value) => {
      const store = new RecordingStore()
      const shapeMode = new ShapeMode({ store, threshold: 0 })
      await expect(shapeMode.handleToolResult(value)).resolves.toEqual({
        shaped: false,
        content: value,
        reason: "not_object_or_array",
      })
      expect(store.data.size).toBe(0)
    })

    it.todo("previews long strings inside JSON: today `{ biography: <long text> }` is shaped to a bare string type")
  })

  describe("large results", () => {
    it("reports the id and the schema of the stored result", async () => {
      const outcome = await new ShapeMode().handleToolResult(largeRows)
      expect(outcome).toEqual({
        shaped: true,
        content: expect.any(String),
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        schema: rowsSchema,
      })
    })

    it("gives the model the same schema and id, plus a hint", async () => {
      const outcome = await new ShapeMode().handleToolResult(largeRows)
      if (!outcome.shaped) {
        throw new Error("Expected a shaped outcome")
      }
      const forTheModel = JSON.parse(outcome.content)
      expect(Object.keys(forTheModel).sort()).toEqual(["hint", "id", "schema"])
      expect(forTheModel.id).toBe(outcome.id)
      expect(forTheModel.schema).toEqual(outcome.schema)
    })

    it("tells the model which tool to call and how to read this result", async () => {
      const shapeMode = new ShapeMode()
      const outcome = await shapeMode.handleToolResult(largeRows)
      if (!outcome.shaped) {
        throw new Error("Expected a shaped outcome")
      }
      const { hint } = JSON.parse(outcome.content)
      expect(hint).toContain("call run_script")
      expect(hint).toContain(`get_data("${outcome.id}")`)
    })

    it("names the custom tool in the hint when toolName is set", async () => {
      const outcome = await new ShapeMode({ toolName: "query_results" }).handleToolResult(largeRows)
      expect(JSON.parse(outcome.content).hint).toContain("call query_results")
      expect(outcome.content).not.toContain("run_script")
    })

    it("gives the model much less text than it received", async () => {
      const outcome = await new ShapeMode().handleToolResult(largeRows)
      expect(outcome.content.length).toBeLessThan(largeRows.length / 10)
    })

    it("stores the original text, byte for byte, under the returned id", async () => {
      const store = new RecordingStore()
      const id = await shape(new ShapeMode({ store }))
      expect(store.data.size).toBe(1)
      expect(store.data.get(id)).toBe(largeRows)
    })

    it("gives every result its own id", async () => {
      const store = new RecordingStore()
      const shapeMode = new ShapeMode({ store })
      expect(await shape(shapeMode)).not.toBe(await shape(shapeMode))
      expect(store.data.size).toBe(2)
    })

    it("shapes a large object as well as a large array", async () => {
      const value = JSON.stringify({ rows: JSON.parse(largeRows) })
      await expect(new ShapeMode().handleToolResult(value)).resolves.toMatchObject({
        shaped: true,
        schema: { type: "object", properties: { rows: { type: "array" } } },
      })
    })
  })

  describe("ratio guard", () => {
    const rowsRatio = JSON.stringify(rowsSchema).length / largeRows.length

    it("returns the data when the schema is not small enough", async () => {
      const store = new RecordingStore()
      await expect(new ShapeMode({ store }).handleToolResult(largeUniqueKeys)).resolves.toEqual({
        shaped: false,
        content: largeUniqueKeys,
        reason: "schema_too_large",
      })
      expect(store.data.size).toBe(0)
    })

    it("shapes when the ratio is exactly maxRatio", async () => {
      await expect(new ShapeMode({ maxRatio: rowsRatio }).handleToolResult(largeRows)).resolves.toMatchObject({
        shaped: true,
      })
    })

    it("returns the data when the ratio is just above maxRatio", async () => {
      const shapeMode = new ShapeMode({ maxRatio: rowsRatio - 0.0001 })
      await expect(shapeMode.handleToolResult(largeRows)).resolves.toMatchObject({
        shaped: false,
        reason: "schema_too_large",
      })
    })
  })

  describe("options", () => {
    it("passes the result text to the token counter", async () => {
      const estimateTokens = vi.fn((): number => 0)
      await new ShapeMode({ estimateTokens }).handleToolResult("some text")
      expect(estimateTokens).toHaveBeenCalledExactlyOnceWith("some text")
    })

    it("follows the threshold option", async () => {
      const value = JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ n: i })))
      await expect(new ShapeMode().handleToolResult(value)).resolves.toMatchObject({ shaped: false })
      await expect(new ShapeMode({ threshold: 10 }).handleToolResult(value)).resolves.toMatchObject({ shaped: true })
    })
  })

  describe("failures never break the tool call", () => {
    it("returns the data and the error when the token counter throws", async () => {
      const error = new Error("counter down")
      const shapeMode = new ShapeMode({
        estimateTokens: (): number => {
          throw error
        },
      })
      await expect(shapeMode.handleToolResult(largeRows)).resolves.toEqual({
        shaped: false,
        content: largeRows,
        reason: "error",
        error,
      })
    })

    it("returns the data and the error when the store rejects", async () => {
      const error = new Error("store down")
      const store = new RecordingStore()
      store.set = async (): Promise<void> => {
        throw error
      }
      await expect(new ShapeMode({ store }).handleToolResult(largeRows)).resolves.toEqual({
        shaped: false,
        content: largeRows,
        reason: "error",
        error,
      })
    })
  })
})

describe("ShapeMode.runScriptToolDefinition", () => {
  it("is named run_script by default", () => {
    expect(new ShapeMode().runScriptToolDefinition.name).toBe("run_script")
  })

  it("follows the toolName option", () => {
    expect(new ShapeMode({ toolName: "query_results" }).runScriptToolDefinition.name).toBe("query_results")
  })

  it("carries the description and input schema for the model", () => {
    const { description, schema } = new ShapeMode().runScriptToolDefinition
    expect(description).toContain("get_data")
    expect(schema.parse({ code: "return 1" })).toEqual({ code: "return 1" })
  })
})

describe("ShapeMode.runScript", () => {
  it("passes the code and the configured limits to the sandbox", async () => {
    const sandbox = new FakeSandbox()
    const shapeMode = new ShapeMode({ sandbox, sandboxLimits: { timeoutMs: 50, memoryBytes: 1024 } })

    await shapeMode.runScript({ code: "return 42" })

    expect(sandbox.calls).toHaveLength(1)
    expect(sandbox.calls[0]?.code).toBe("return 42")
    expect(sandbox.calls[0]?.limits).toEqual({ timeoutMs: 50, memoryBytes: 1024 })
  })

  it("uses the default limits when none are configured", async () => {
    const sandbox = new FakeSandbox()
    await new ShapeMode({ sandbox }).runScript({ code: "" })
    expect(sandbox.calls[0]?.limits).toEqual({ timeoutMs: 30000 })
  })

  it("lets the script read a result shaped by the same instance, using the default store", async () => {
    let id = ""
    const sandbox = new FakeSandbox(async (getData) => ((await getData(id)) as unknown[]).length)
    const shapeMode = new ShapeMode({ sandbox })
    id = await shape(shapeMode)

    await expect(shapeMode.runScript({ code: "" })).resolves.toBe("500")
  })

  it("gives the sandbox the stored text, byte for byte, and leaves parsing to it", async () => {
    const sandbox = new FakeSandbox()
    const shapeMode = new ShapeMode({ sandbox })
    const id = await shape(shapeMode)
    await shapeMode.runScript({ code: "" })

    await expect(sandbox.calls[0]?.getData(id)).resolves.toBe(largeRows)
  })

  it("lets one script combine several stored results", async () => {
    const ids = { rows: "", customers: "" }
    const sandbox = new FakeSandbox(async (getData) => {
      const rows = (await getData(ids.rows)) as unknown[]
      const customers = (await getData(ids.customers)) as unknown[]
      return { rows: rows.length, customers: customers.length }
    })
    const shapeMode = new ShapeMode({ sandbox })
    ids.rows = await shape(shapeMode, largeRows)
    ids.customers = await shape(shapeMode, largeCustomers)

    await expect(shapeMode.runScript({ code: "" })).resolves.toBe('{"rows":500,"customers":300}')
  })

  it("lets a script that reads nothing run", async () => {
    const sandbox = new FakeSandbox(async () => "no data needed")
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe('"no data needed"')
  })

  it("tells the model when an id is unknown, and how to recover", async () => {
    const sandbox = new FakeSandbox(async (getData) => getData("nope"))

    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe(
      'Script failed (runtime): No stored result with id "nope". It may have expired: call the original tool again.',
    )
  })

  it("treats a custom store that resolves to undefined as an unknown id", async () => {
    const sandbox = new FakeSandbox(async (getData) => getData("abc"))
    const store = { set: async (): Promise<void> => {}, get: async (): Promise<undefined> => undefined }

    await expect(new ShapeMode({ sandbox, store }).runScript({ code: "" })).resolves.toContain(
      'No stored result with id "abc"',
    )
  })

  it("does not find results shaped by another instance", async () => {
    const id = await shape(new ShapeMode())
    const sandbox = new FakeSandbox(async (getData) => getData(id))

    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toContain("No stored result")
  })

  it("finds results shaped by another instance when they share a store", async () => {
    const store = new RecordingStore()
    const id = await shape(new ShapeMode({ store }))
    const sandbox = new FakeSandbox(async (getData) => ((await getData(id)) as unknown[]).length)

    await expect(new ShapeMode({ store, sandbox }).runScript({ code: "" })).resolves.toBe("500")
  })

  it("returns the script output on success", async () => {
    const sandbox = new FixedSandbox({ ok: true, json: '{"count":3}', logs: ["ignored"] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe('{"count":3}')
  })

  it.each([
    ["syntax", "Unexpected token"],
    ["runtime", "rows.map is not a function"],
    ["timeout", "Timed out after 30000ms"],
    ["memory", "Out of memory"],
    ["not_serializable", "Result is not JSON"],
  ] as const)("describes a %s failure to the model", async (kind, message) => {
    const sandbox = new FixedSandbox({ ok: false, error: { kind, message }, logs: [] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe(
      `Script failed (${kind}): ${message}`,
    )
  })

  it("rejects when the sandbox itself crashes", async () => {
    const sandbox = new FakeSandbox()
    sandbox.run = async (): Promise<never> => {
      throw new Error("sandbox crashed")
    }
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).rejects.toThrow("sandbox crashed")
  })

  describe("with the default sandbox", () => {
    it("runs a real script against a stored result", async () => {
      const shapeMode = new ShapeMode()
      const id = await shape(shapeMode)
      const code = `const rows = await get_data("${id}")\nreturn rows.filter((row) => row.status === "open").length`

      await expect(shapeMode.runScript({ code })).resolves.toBe("250")
    })

    it("joins two stored results in one script", async () => {
      const shapeMode = new ShapeMode()
      const rows = await shape(shapeMode, largeRows)
      const customers = await shape(shapeMode, largeCustomers)
      const code = `return (await get_data("${rows}")).length + (await get_data("${customers}")).length`

      await expect(shapeMode.runScript({ code })).resolves.toBe("800")
    })

    it("tells the model about an unknown id", async () => {
      await expect(new ShapeMode().runScript({ code: 'return await get_data("nope")' })).resolves.toBe(
        'Script failed (runtime): No stored result with id "nope". It may have expired: call the original tool again.',
      )
    })

    it("tells the model about a syntax error", async () => {
      await expect(new ShapeMode().runScript({ code: "return (" })).resolves.toMatch(/^Script failed \(syntax\): /)
    })

    it("applies the configured timeout", async () => {
      const shapeMode = new ShapeMode({ sandboxLimits: { timeoutMs: 20 } })
      const code = "await new Promise((resolve) => setTimeout(resolve, 5000))"

      await expect(shapeMode.runScript({ code })).resolves.toBe(
        "Script failed (timeout): The script did not finish within 20ms.",
      )
    })
  })
})
