import { describe, expect, it, vi } from "vitest"
import { InMemoryFileSystem } from "../../src/core/FileSystem/InMemoryFileSystem.js"
import type { FileSystem } from "../../src/core/FileSystem/types.js"
import { QuickJSSandbox } from "../../src/core/Sandbox/QuickJS/QuickJSSandbox.js"
import { ShapeMode } from "../../src/core/ShapeMode.js"
import type { ToolResultOutcome } from "../../src/core/types.js"
import {
  FakeSandbox,
  type FakeScript,
  FixedSandbox,
  largeCustomers,
  largeRows,
  largeText,
  largeUniqueKeys,
  RecordingFileSystem,
  readText,
} from "../fixtures.js"

const rowsSchema = {
  type: "array",
  items: {
    type: "object",
    properties: { id: { type: "string" }, status: { type: "string" }, amount: { type: "integer" } },
    required: ["id", "status", "amount"],
  },
}

/** Shapes a large result under an id and returns what was decided, which has to be that it's stored. */
async function store(
  shapeMode: ShapeMode,
  id: string = "call_1",
  value: string = largeRows,
): Promise<Extract<ToolResultOutcome, { stored: true }>> {
  const outcome = await shapeMode.handleToolResult(id, value)
  if (!outcome.stored) {
    throw new Error(`Expected the result to be shaped, got "${outcome.reason}"`)
  }
  return outcome
}

/** Shapes a large result under an id and returns the path scripts read it at. */
async function shape(shapeMode: ShapeMode, id: string = "call_1", value: string = largeRows): Promise<string> {
  return (await store(shapeMode, id, value)).path
}

/** A ShapeMode whose sandbox is a fake one, and the file system it saves results in. */
function withFakeSandbox(script?: FakeScript): {
  fileSystem: RecordingFileSystem
  sandbox: FakeSandbox
  shapeMode: ShapeMode
} {
  const fileSystem = new RecordingFileSystem()
  const sandbox = new FakeSandbox(script)
  return { fileSystem, sandbox, shapeMode: new ShapeMode({ fileSystem, sandbox }) }
}

describe("ShapeMode.handleToolResult", () => {
  describe("small results", () => {
    it("returns a result below the threshold unchanged", async () => {
      const fileSystem = new RecordingFileSystem()
      const outcome = await new ShapeMode({ fileSystem }).handleToolResult("call_1", '{"a":1}')
      expect(outcome).toEqual({ stored: false, reason: "below_threshold" })
      expect(fileSystem.data.size).toBe(0)
    })

    it("returns a result exactly at the threshold unchanged", async () => {
      const shapeMode = new ShapeMode({ threshold: 10, estimateTokens: (): number => 10 })
      await expect(shapeMode.handleToolResult("call_1", largeRows)).resolves.toEqual({
        stored: false,
        reason: "below_threshold",
      })
    })

    it("shapes a result one token above the threshold", async () => {
      const shapeMode = new ShapeMode({ threshold: 10, estimateTokens: (): number => 11 })
      await expect(shapeMode.handleToolResult("call_1", largeRows)).resolves.toMatchObject({ stored: true })
    })

    it("returns an empty string unchanged", async () => {
      await expect(new ShapeMode().handleToolResult("call_1", "")).resolves.toEqual({
        stored: false,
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
      const fileSystem = new RecordingFileSystem()
      const shapeMode = new ShapeMode({ fileSystem, threshold: 0 })
      await expect(shapeMode.handleToolResult("call_1", value)).resolves.toEqual({
        stored: false,
        reason: "not_object_or_array",
      })
      expect(fileSystem.data.size).toBe(0)
    })

    it.todo("previews long strings inside JSON: today `{ biography: <long text> }` is shaped to a bare string type")
  })

  describe("large results", () => {
    it("reports the id it was given, the path and the schema of the stored result", async () => {
      const outcome = await new ShapeMode().handleToolResult("call_1", largeRows)
      expect(outcome).toEqual({
        stored: true,
        content: expect.any(String),
        id: "call_1",
        path: "tool-results/call_1",
        schema: rowsSchema,
      })
    })

    it("gives the model the same schema and path, plus a hint", async () => {
      const outcome = await new ShapeMode().handleToolResult("call_1", largeRows)
      if (!outcome.stored) {
        throw new Error("Expected a shaped outcome")
      }
      const forTheModel = JSON.parse(outcome.content)
      expect(Object.keys(forTheModel).sort()).toEqual(["hint", "path", "schema"])
      expect(forTheModel.path).toBe(outcome.path)
      expect(forTheModel.schema).toEqual(outcome.schema)
    })

    it("saves the result in the results directory of the file system it was given", async () => {
      const fileSystem: FileSystem = Object.assign(new RecordingFileSystem(), { resultsDir: "data" })
      const outcome = await new ShapeMode({ fileSystem }).handleToolResult("call_1", largeRows)
      expect(outcome).toMatchObject({ stored: true, path: "data/call_1" })
      await expect(readText(fileSystem, "data/call_1")).resolves.toBe(largeRows)
    })

    it("tells the model which tool to call and how to read this result", async () => {
      const shapeMode = new ShapeMode()
      const outcome = await shapeMode.handleToolResult("call_1", largeRows)
      if (!outcome.stored) {
        throw new Error("Expected a shaped outcome")
      }
      const { hint } = JSON.parse(outcome.content)
      expect(hint).toContain("call run_script")
      expect(hint).toContain(`JSON.parse(await fs.readFile("${outcome.path}", "utf8"))`)
    })

    it("names the custom tool in the hint when toolName is set", async () => {
      const outcome = await store(new ShapeMode({ toolName: "query_results" }))
      expect(JSON.parse(outcome.content).hint).toContain("call query_results")
      expect(outcome.content).not.toContain("run_script")
    })

    it("gives the model much less text than it received", async () => {
      const outcome = await store(new ShapeMode())
      expect(outcome.content.length).toBeLessThan(largeRows.length / 10)
    })

    it("stores the original text, byte for byte, at the returned path", async () => {
      const fileSystem = new RecordingFileSystem()
      const path = await shape(new ShapeMode({ fileSystem }))
      expect(fileSystem.data.size).toBe(1)
      expect(fileSystem.data.get(path)).toBe(largeRows)
    })

    it("saves a result under an id that holds a slash in a subfolder", async () => {
      const fileSystem = new RecordingFileSystem()
      const outcome = await new ShapeMode({ fileSystem }).handleToolResult("thread_1/call_1", largeRows)
      expect(outcome).toMatchObject({ stored: true, path: "tool-results/thread_1/call_1" })
      await expect(fileSystem.readdir("tool-results")).resolves.toEqual(["thread_1"])
    })

    it.each([
      ["climbs out of the results directory", "../scratch/call_1"],
      ["climbs out of every directory", "../../etc/passwd"],
      ["is the results directory itself", "."],
      ["is empty", ""],
      ["holds a backslash", "..\\call_1"],
      ["holds a new line", "call\n1"],
    ])("returns the data and stores nothing when the id %s", async (_label, id) => {
      const fileSystem = new RecordingFileSystem()
      const outcome = await new ShapeMode({ fileSystem }).handleToolResult(id, largeRows)
      expect(outcome).toMatchObject({ stored: false, reason: "error" })
      expect(fileSystem.data.size).toBe(0)
    })

    it("keeps results with different ids apart", async () => {
      const fileSystem = new RecordingFileSystem()
      const shapeMode = new ShapeMode({ fileSystem })
      expect(await shape(shapeMode, "call_1")).not.toBe(await shape(shapeMode, "call_2", largeCustomers))
      expect(fileSystem.data.get("tool-results/call_1")).toBe(largeRows)
      expect(fileSystem.data.get("tool-results/call_2")).toBe(largeCustomers)
    })

    it("replaces the result when the same id comes again", async () => {
      const fileSystem = new RecordingFileSystem()
      const shapeMode = new ShapeMode({ fileSystem })
      await shape(shapeMode, "call_1", largeRows)
      await shape(shapeMode, "call_1", largeCustomers)
      expect([...fileSystem.data.entries()]).toEqual([["tool-results/call_1", largeCustomers]])
    })

    it("shapes a large object as well as a large array", async () => {
      const value = JSON.stringify({ rows: JSON.parse(largeRows) })
      await expect(new ShapeMode().handleToolResult("call_1", value)).resolves.toMatchObject({
        stored: true,
        schema: { type: "object", properties: { rows: { type: "array" } } },
      })
    })
  })

  describe("ratio guard", () => {
    const rowsRatio = JSON.stringify(rowsSchema).length / largeRows.length

    it("returns the data when the schema is not small enough", async () => {
      const fileSystem = new RecordingFileSystem()
      await expect(new ShapeMode({ fileSystem }).handleToolResult("call_1", largeUniqueKeys)).resolves.toEqual({
        stored: false,
        reason: "schema_too_large",
      })
      expect(fileSystem.data.size).toBe(0)
    })

    it("shapes when the ratio is exactly maxRatio", async () => {
      await expect(new ShapeMode({ maxRatio: rowsRatio }).handleToolResult("call_1", largeRows)).resolves.toMatchObject(
        {
          stored: true,
        },
      )
    })

    it("returns the data when the ratio is just above maxRatio", async () => {
      const shapeMode = new ShapeMode({ maxRatio: rowsRatio - 0.0001 })
      await expect(shapeMode.handleToolResult("call_1", largeRows)).resolves.toMatchObject({
        stored: false,
        reason: "schema_too_large",
      })
    })
  })

  describe("options", () => {
    it("passes the result text to the token counter", async () => {
      const estimateTokens = vi.fn((): number => 0)
      await new ShapeMode({ estimateTokens }).handleToolResult("call_1", "some text")
      expect(estimateTokens).toHaveBeenCalledExactlyOnceWith("some text")
    })

    it("follows the threshold option", async () => {
      const value = JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ n: i })))
      await expect(new ShapeMode().handleToolResult("call_1", value)).resolves.toMatchObject({ stored: false })
      await expect(new ShapeMode({ threshold: 10 }).handleToolResult("call_1", value)).resolves.toMatchObject({
        stored: true,
      })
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
      await expect(shapeMode.handleToolResult("call_1", largeRows)).resolves.toEqual({
        stored: false,
        reason: "error",
        error,
      })
    })

    it("returns the data and the error when the file system rejects", async () => {
      const error = new Error("disk down")
      const fileSystem = new RecordingFileSystem()
      fileSystem.writeFile = async (): Promise<void> => {
        throw error
      }
      await expect(new ShapeMode({ fileSystem }).handleToolResult("call_1", largeRows)).resolves.toEqual({
        stored: false,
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

  it("tells the model about a feature that was added, and lets scripts call it", async () => {
    const today = {
      name: "today",
      usage: "today()",
      parameters: [],
      answersJson: false,
      global: true,
      doc: "`await today()` gives the date of the day.",
      run: async (): Promise<string> => "2026-12-22",
    }
    const shapeMode = new ShapeMode({ features: [today] })
    const { description } = shapeMode.runScriptToolDefinition
    expect(description).toContain("`await today()` gives the date of the day.\nThe result contains")
    expect(description).toContain("await jq(path, filter)")
    await expect(shapeMode.runScript({ code: "return await today()" })).resolves.toBe("2026-12-22")
  })

  it("carries the description and input schema for the model", () => {
    const { description, schema } = new ShapeMode().runScriptToolDefinition
    expect(description).toContain("fs.readFile")
    expect(schema.parse({ code: "return 1" })).toEqual({ code: "return 1" })
  })
})

describe("ShapeMode.handleToolFile", () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255])

  it("saves the file in the results directory and reports where, what and how big", async () => {
    const fileSystem = new RecordingFileSystem()
    const outcome = await new ShapeMode({ fileSystem }).handleToolFile("call_1", { data: png, mimeType: "image/png" })
    expect(outcome).toEqual({
      stored: true,
      content: expect.any(String),
      id: "call_1",
      path: "tool-results/call_1",
      size: 10,
      mimeType: "image/png",
    })
    await expect(fileSystem.readFile("tool-results/call_1")).resolves.toEqual(png)
  })

  it("gives the model the path, the type, the size and a hint, and none of the bytes", async () => {
    const outcome = await new ShapeMode().handleToolFile("call_1", { data: png, mimeType: "image/png" })
    if (!outcome.stored) {
      throw new Error("Expected a stored outcome")
    }
    const forTheModel = JSON.parse(outcome.content)
    expect(forTheModel).toEqual({
      path: "tool-results/call_1",
      mimeType: "image/png",
      size: 10,
      hint: expect.any(String),
    })
    expect(forTheModel.hint).toContain("run_script")
    expect(forTheModel.hint).toContain('await fs.readFile("tool-results/call_1"), which gives a Buffer as in Node')
    for (const encoding of ['"utf8"', '"base64"']) {
      expect(forTheModel.hint).toContain(encoding)
    }
  })

  it("names the script tool as it was configured", async () => {
    const outcome = await new ShapeMode({ toolName: "query" }).handleToolFile("call_1", { data: png })
    expect(outcome.stored && JSON.parse(outcome.content).hint).toContain("call query with a script")
  })

  it("stores a file whose type is not known, and leaves the type out", async () => {
    const outcome = await new ShapeMode().handleToolFile("call_1", { data: png })
    expect(outcome).toMatchObject({ stored: true, mimeType: undefined, size: 10 })
    expect(outcome.stored && Object.keys(JSON.parse(outcome.content))).toEqual(["path", "size", "hint"])
  })

  it("stores any file, however small: there's no threshold for bytes", async () => {
    const fileSystem = new RecordingFileSystem()
    const shapeMode = new ShapeMode({ fileSystem, threshold: 1_000_000 })
    await expect(shapeMode.handleToolFile("tiny", { data: new Uint8Array([1]) })).resolves.toMatchObject({
      stored: true,
      size: 1,
    })
    await expect(shapeMode.handleToolFile("empty", { data: new Uint8Array(0) })).resolves.toMatchObject({
      stored: true,
      size: 0,
    })
    expect([...fileSystem.data.keys()]).toEqual(["tool-results/tiny", "tool-results/empty"])
  })

  it("saves several files of one tool call in a folder of their own", async () => {
    const shapeMode = new ShapeMode()
    await expect(shapeMode.handleToolFile("call_1/1", { data: png })).resolves.toMatchObject({
      path: "tool-results/call_1/1",
    })
    await expect(shapeMode.handleToolFile("call_1/2", { data: png })).resolves.toMatchObject({
      path: "tool-results/call_1/2",
    })
    await expect(shapeMode.runScript({ code: 'return await fs.readdir("tool-results/call_1")' })).resolves.toBe(
      '["1","2"]',
    )
  })

  it.each(["../scratch/a", "..", "", "a\\b"])("never throws: the id %j is reported as an error", async (id) => {
    const fileSystem = new RecordingFileSystem()
    const outcome = await new ShapeMode({ fileSystem }).handleToolFile(id, { data: png })
    expect(outcome).toEqual({ stored: false, reason: "error", error: expect.any(Error) })
    expect(fileSystem.data.size).toBe(0)
  })

  it("never throws: a file system that fails is reported as an error", async () => {
    const down = new Error("disk full")
    const fileSystem: FileSystem = Object.assign(new RecordingFileSystem(), {
      writeFile: async (): Promise<void> => {
        throw down
      },
    })
    await expect(new ShapeMode({ fileSystem }).handleToolFile("call_1", { data: png })).resolves.toEqual({
      stored: false,
      reason: "error",
      error: down,
    })
  })

  it("lets a script read the file it stored, in every encoding", async () => {
    const shapeMode = new ShapeMode()
    await shapeMode.handleToolFile("logo", { data: png, mimeType: "image/png" })
    await shapeMode.handleToolFile("report", { data: new TextEncoder().encode("id,total\n1,20"), mimeType: "text/csv" })

    await expect(
      shapeMode.runScript({ code: 'return await fs.readFile("tool-results/logo", "base64")' }),
    ).resolves.toBe("iVBORw0KGgoA/w==")
    await expect(
      shapeMode.runScript({ code: 'return [...(await fs.readFile("tool-results/logo", "buffer"))].slice(0, 4)' }),
    ).resolves.toBe("[137,80,78,71]")
    await expect(
      shapeMode.runScript({ code: 'return (await fs.readFile("tool-results/report", "utf8")).split("\\n").length' }),
    ).resolves.toBe("2")
    await expect(shapeMode.runScript({ code: 'return (await fs.stat("tool-results/logo")).size' })).resolves.toBe("10")
  })

  it("tells a script that reads the file as text that it is not text", async () => {
    const shapeMode = new ShapeMode()
    await shapeMode.handleToolFile("logo", { data: png })
    await expect(shapeMode.runScript({ code: 'return await fs.readFile("tool-results/logo", "utf8")' })).resolves.toBe(
      'Script failed (runtime, line 1): tool-results/logo is not UTF-8 text: read it without an encoding, or with "base64".',
    )
  })

  describe("when images are left in the result", () => {
    it.each(["image/png", "image/jpeg", "image/svg+xml", "image/*"])(
      "does not store a file of type %s",
      async (mimeType) => {
        const fileSystem = new RecordingFileSystem()
        const shapeMode = new ShapeMode({ fileSystem, storeImages: false })
        await expect(shapeMode.handleToolFile("call_1", { data: png, mimeType })).resolves.toEqual({
          stored: false,
          reason: "image",
        })
        expect(fileSystem.data.size).toBe(0)
      },
    )

    it.each([["application/pdf"], ["text/csv"], ["audio/mpeg"], ["application/image/png"], [undefined]])(
      "still stores a file of type %s",
      async (mimeType) => {
        const shapeMode = new ShapeMode({ storeImages: false })
        await expect(shapeMode.handleToolFile("call_1", { data: png, mimeType })).resolves.toMatchObject({
          stored: true,
          path: "tool-results/call_1",
        })
      },
    )

    it("stores images when the option is not given, or is true", async () => {
      for (const options of [{}, { storeImages: true }]) {
        await expect(
          new ShapeMode(options).handleToolFile("call_1", { data: png, mimeType: "image/png" }),
        ).resolves.toMatchObject({ stored: true })
      }
    })
  })

  it("keeps the file read-only for scripts", async () => {
    const shapeMode = new ShapeMode()
    await shapeMode.handleToolFile("logo", { data: png })
    await expect(
      shapeMode.runScript({ code: 'await fs.writeFile("tool-results/logo", new Uint8Array(1))' }),
    ).resolves.toContain("tool-results is read-only")
  })
})

describe("ShapeMode.runScript", () => {
  it("passes the code to the sandbox", async () => {
    const { sandbox, shapeMode } = withFakeSandbox()
    await shapeMode.runScript({ code: "return 42" })
    expect(sandbox.calls).toEqual([{ code: "return 42" }])
  })

  it("lets the script read a result shaped by the same instance", async () => {
    const { shapeMode } = withFakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
    await shape(shapeMode)

    await expect(shapeMode.runScript({ code: "" })).resolves.toBe("500")
  })

  it("lets one script combine several stored results", async () => {
    const { shapeMode } = withFakeSandbox(async (getData) => {
      const rows = (await getData("call_1")) as unknown[]
      const customers = (await getData("call_2")) as unknown[]
      return { rows: rows.length, customers: customers.length }
    })
    await shape(shapeMode, "call_1", largeRows)
    await shape(shapeMode, "call_2", largeCustomers)

    await expect(shapeMode.runScript({ code: "" })).resolves.toBe('{"rows":500,"customers":500}')
  })

  it("lets a script that reads nothing run", async () => {
    const { shapeMode } = withFakeSandbox(async () => "no data needed")
    await expect(shapeMode.runScript({ code: "" })).resolves.toBe('"no data needed"')
  })

  it("tells the model when an id is unknown, and how to recover", async () => {
    const { shapeMode } = withFakeSandbox(async (getData) => getData("nope"))

    await expect(shapeMode.runScript({ code: "" })).resolves.toBe(
      "Script failed (runtime): No such file: tool-results/nope. It may have expired: call the original tool again.",
    )
  })

  it("gives the model what a custom file system says about a missing file", async () => {
    const missing = async (): Promise<never> => {
      throw new Error("Nothing at tool-results/abc: fetch it again.")
    }
    const fileSystem: FileSystem = {
      resultsDir: "tool-results",
      readFile: missing,
      createReadStream: (): AsyncIterable<Uint8Array> => ({
        [Symbol.asyncIterator]: (): AsyncIterator<Uint8Array> => ({ next: missing }),
      }),
      writeFile: async (): Promise<void> => {},
      readdir: async (): Promise<string[]> => [],
      stat: missing,
      unlink: missing,
    }
    const sandbox = new FakeSandbox(async (getData) => getData("abc"))

    await expect(new ShapeMode({ sandbox, fileSystem }).runScript({ code: "" })).resolves.toBe(
      "Script failed (runtime): Nothing at tool-results/abc: fetch it again.",
    )
  })

  it("does not find results shaped by another instance", async () => {
    await shape(new ShapeMode())
    const { shapeMode } = withFakeSandbox(async (getData) => getData("call_1"))

    await expect(shapeMode.runScript({ code: "" })).resolves.toContain("No such file")
  })

  it("finds results shaped by another instance when they share a file system", async () => {
    const { fileSystem, shapeMode } = withFakeSandbox(
      async (getData) => ((await getData("call_1")) as unknown[]).length,
    )
    await shape(new ShapeMode({ fileSystem }))

    await expect(shapeMode.runScript({ code: "" })).resolves.toBe("500")
  })

  it("gives a sandbox passed on its own the files it saved: a sandbox holds none", async () => {
    const sandbox = new FakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
    const shapeMode = new ShapeMode({ sandbox })
    await shape(shapeMode)

    await expect(shapeMode.runScript({ code: "" })).resolves.toBe("500")
  })

  it("gives each scope its own files, with the same settings", async () => {
    const fileSystem = new InMemoryFileSystem()
    const shapeMode = new ShapeMode({ fileSystem, toolName: "query" })
    const a = shapeMode.scope("thread-a")
    const b = shapeMode.scope("thread-b")
    await a.handleToolResult("call_1", largeCustomers)

    const count = { code: 'return (await fs.readdir("tool-results")).length' }
    await expect(a.runScript(count)).resolves.toBe("1")
    await expect(b.runScript(count)).resolves.toBe("0")
    expect(() => shapeMode.scope("a/b")).toThrow("Invalid scope")
    await expect(fileSystem.readdir("tool-results")).resolves.toEqual(["thread-a"])
    expect(a.runScriptToolDefinition).toEqual(shapeMode.runScriptToolDefinition)
  })

  it("lets one sandbox serve two instances, each with its own files", async () => {
    const sandbox = new FakeSandbox(async (getData) => ((await getData("call_1")) as unknown[]).length)
    const withRows = new ShapeMode({ sandbox })
    const empty = new ShapeMode({ sandbox })
    await shape(withRows)

    await expect(withRows.runScript({ code: "" })).resolves.toBe("500")
    await expect(empty.runScript({ code: "" })).resolves.toContain("No such file: tool-results/call_1.")
  })

  describe("an output above the threshold", () => {
    it("is cut, and the model is told how large it was and how to get less", async () => {
      const sandbox = new FixedSandbox({ ok: true, result: largeRows, logs: [] })
      const output = await new ShapeMode({ sandbox, threshold: 100 }).runScript({ code: "" })

      const [kept, note] = output.split("\n\n[")
      expect(largeRows.startsWith(kept as string)).toBe(true)
      expect(kept).toHaveLength(299)
      expect(note).toBe(
        `Output cut: it was about ${Math.ceil(largeRows.length / 3)} tokens, and a script can send back 100 at most. ` +
          "Return less: filter, count or aggregate in the script, " +
          "or save the whole value with fs.writeFile in scratch and return a summary.]",
      )
    })

    it("counts the logs with the output", async () => {
      const logs = [{ level: "log" as const, content: largeText }]
      const sandbox = new FixedSandbox({ ok: true, result: "1", logs })
      const output = await new ShapeMode({ sandbox, threshold: 100 }).runScript({ code: "" })
      expect(output).toContain("[Output cut: ")
      expect(output.length).toBeLessThan(600)
    })

    it("does not offer to save the value when scripts can't write", async () => {
      const fileSystem: FileSystem = Object.assign(new RecordingFileSystem(), { writeDir: undefined })
      const sandbox = new FakeSandbox(async () => largeText)
      const output = await new ShapeMode({ fileSystem, sandbox, threshold: 100 }).runScript({ code: "" })
      expect(output).toContain("Return less: filter, count or aggregate in the script.]")
    })

    it("leaves an output at the threshold as it is", async () => {
      const sandbox = new FixedSandbox({ ok: true, result: "x".repeat(300), logs: [] })
      await expect(new ShapeMode({ sandbox, threshold: 100 }).runScript({ code: "" })).resolves.toBe("x".repeat(300))
    })
  })

  it("returns the script output on success", async () => {
    const sandbox = new FixedSandbox({ ok: true, result: '{"count":3}', logs: [] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe('{"count":3}')
  })

  it("says so, and how to get a result, when the script returned nothing and printed nothing", async () => {
    const sandbox = new FixedSandbox({ ok: true, result: undefined, logs: [] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe(
      "The script finished without returning a value. Use `return` to get a result back.",
    )
  })

  it("returns an empty string a script returned on purpose, not the sentence", async () => {
    const sandbox = new FixedSandbox({ ok: true, result: "", logs: [] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe("")
  })

  it("returns what the script printed after its output, with the level of each line", async () => {
    const logs = [
      { level: "log", content: "first" },
      { level: "warn", content: '{"a":1} second' },
    ] as const
    const sandbox = new FixedSandbox({ ok: true, result: '{"count":3}', logs: [...logs] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe(
      '{"count":3}\n\nLogs:\n[log] first\n[warn] {"a":1} second',
    )
  })

  it("returns only what the script printed when it returned nothing", async () => {
    const sandbox = new FixedSandbox({ ok: true, result: undefined, logs: [{ level: "log", content: "done" }] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe("Logs:\n[log] done")
  })

  it("returns what the script printed before it failed", async () => {
    const error = { kind: "runtime", message: "rows.map is not a function", line: 4 } as const
    const sandbox = new FixedSandbox({ ok: false, error, logs: [{ level: "error", content: "got here" }] })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe(
      "Script failed (runtime, line 4): rows.map is not a function\n\nLogs:\n[error] got here",
    )
  })

  it("tells the model the line of a failure when the sandbox knows it", async () => {
    const sandbox = new FixedSandbox({
      ok: false,
      error: { kind: "syntax", message: "Unexpected token", line: 2 },
      logs: [],
    })
    await expect(new ShapeMode({ sandbox }).runScript({ code: "" })).resolves.toBe(
      "Script failed (syntax, line 2): Unexpected token",
    )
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
    const { sandbox, shapeMode } = withFakeSandbox()
    sandbox.run = async (): Promise<never> => {
      throw new Error("sandbox crashed")
    }
    await expect(shapeMode.runScript({ code: "" })).rejects.toThrow("sandbox crashed")
  })

  describe("with the default sandbox", () => {
    /** Shapes a large result and returns the path scripts read it at. */
    const shapePath = (shapeMode: ShapeMode, value: string = largeRows, id: string = "call_1"): Promise<string> =>
      shape(shapeMode, id, value)

    it("runs a real script against a stored result", async () => {
      const shapeMode = new ShapeMode()
      const path = await shapePath(shapeMode)
      const code = `const rows = JSON.parse(await fs.readFile("${path}"))\nreturn rows.filter((row) => row.status === "open").length`

      await expect(shapeMode.runScript({ code })).resolves.toBe("250")
    })

    it("runs the very call the hint gives to the model", async () => {
      const shapeMode = new ShapeMode()
      const outcome = await store(shapeMode)
      const call = /reads it with (.*)\.$/.exec(JSON.parse(outcome.content).hint)?.[1]

      await expect(shapeMode.runScript({ code: `return (${call}).length` })).resolves.toBe("500")
    })

    it("joins two stored results in one script", async () => {
      const shapeMode = new ShapeMode()
      const rows = await shapePath(shapeMode, largeRows)
      const customers = await shapePath(shapeMode, largeCustomers, "call_2")
      const code = `const read = async (path) => JSON.parse(await fs.readFile(path))\nreturn (await read("${rows}")).length + (await read("${customers}")).length`

      await expect(shapeMode.runScript({ code })).resolves.toBe("1000")
    })

    it("lists the stored results", async () => {
      const shapeMode = new ShapeMode()
      const path = await shapePath(shapeMode)
      const code = 'return [await fs.readdir("/"), await fs.readdir("tool-results"), await fs.readdir("/scratch")]'

      await expect(shapeMode.runScript({ code })).resolves.toBe(
        JSON.stringify([["tool-results", "scratch"], [path.replace("tool-results/", "")], []]),
      )
    })

    it("lets one script save what it computed for a later script", async () => {
      const shapeMode = new ShapeMode()
      const path = await shapePath(shapeMode)
      const save = `const rows = JSON.parse(await fs.readFile("${path}"))\nconst open = rows.filter((row) => row.status === "open")\nawait fs.writeFile("/scratch/open.json", JSON.stringify(open))\nreturn (await fs.stat("/scratch/open.json")).size > 0`
      const reuse = 'return JSON.parse(await fs.readFile("/scratch/open.json")).length'

      await expect(shapeMode.runScript({ code: save })).resolves.toBe("true")
      await expect(shapeMode.runScript({ code: reuse })).resolves.toBe("250")
    })

    it("does not let a script change a stored result", async () => {
      const shapeMode = new ShapeMode()
      const path = await shapePath(shapeMode)

      await expect(shapeMode.runScript({ code: `await fs.writeFile("${path}", "[]")\nreturn 1` })).resolves.toBe(
        "Script failed (runtime, line 1): tool-results is read-only: use scratch instead.",
      )
      await expect(shapeMode.runScript({ code: `await fs.unlink("${path}")\nreturn 1` })).resolves.toBe(
        "Script failed (runtime, line 1): tool-results is read-only: use scratch instead.",
      )
      await expect(
        shapeMode.runScript({ code: `return JSON.parse(await fs.readFile("${path}")).length` }),
      ).resolves.toBe("500")
    })

    it("filters a stored result before the script reads it", async () => {
      const shapeMode = new ShapeMode()
      const path = await shapePath(shapeMode)
      const code = `const ids = await jq("${path}", '[.[] | select(.status == "open") | .id]')\nreturn [ids.length, typeof ids[0]]`

      await expect(shapeMode.runScript({ code })).resolves.toBe('[250,"string"]')
    })

    it("tells the model what is wrong with its filter", async () => {
      const shapeMode = new ShapeMode()
      const path = await shapePath(shapeMode)

      await expect(shapeMode.runScript({ code: `\nreturn await jq("${path}", ".[]")` })).resolves.toBe(
        "Script failed (runtime, line 2): The jq filter must produce exactly one value. To return several, wrap the filter in [ ].",
      )
    })

    it("checks the path before the filter", async () => {
      await expect(new ShapeMode().runScript({ code: 'return await jq("tool-results/nope", ".")' })).resolves.toMatch(
        /No such file: tool-results\/nope\./,
      )
    })

    it("accepts the path with a slash in front, as models often write it", async () => {
      const shapeMode = new ShapeMode()
      const path = await shapePath(shapeMode)
      const code = `return JSON.parse(await fs.readFile("/${path}")).length`

      await expect(shapeMode.runScript({ code })).resolves.toBe("500")
    })

    it("tells the model about an unknown file", async () => {
      await expect(new ShapeMode().runScript({ code: 'return await fs.readFile("tool-results/nope")' })).resolves.toBe(
        "Script failed (runtime, line 1): No such file: tool-results/nope. It may have expired: call the original tool again.",
      )
    })

    it("gives the model a returned text as it is, and JSON for the rest", async () => {
      const shapeMode = new ShapeMode()
      await expect(shapeMode.runScript({ code: 'return ["open: 250", "closed: 250"].join("\\n")' })).resolves.toBe(
        "open: 250\nclosed: 250",
      )
      await expect(shapeMode.runScript({ code: "return JSON.stringify({ open: 250 })" })).resolves.toBe('{"open":250}')
      await expect(shapeMode.runScript({ code: "return { open: 250 }" })).resolves.toBe('{"open":250}')
    })

    it("lets a script that only writes a file finish, and tells the model nothing was returned", async () => {
      const shapeMode = new ShapeMode()
      await expect(shapeMode.runScript({ code: 'await fs.writeFile("scratch/a.txt", "1")' })).resolves.toBe(
        "The script finished without returning a value. Use `return` to get a result back.",
      )
      await expect(shapeMode.runScript({ code: 'return await fs.readFile("scratch/a.txt", "utf8")' })).resolves.toBe(
        "1",
      )
    })

    it("gives the model only the logs of a script that printed and returned nothing", async () => {
      await expect(new ShapeMode().runScript({ code: 'console.log("saved", 3)' })).resolves.toBe("Logs:\n[log] saved 3")
    })

    it("tells the model about a syntax error", async () => {
      await expect(new ShapeMode().runScript({ code: "return (" })).resolves.toMatch(
        /^Script failed \(syntax, line 1\): /,
      )
    })

    it("tells the model where a script failed and what it printed before", async () => {
      const code = 'console.log("rows", [1, 2])\nconst rows = null\nreturn rows.length'
      await expect(new ShapeMode().runScript({ code })).resolves.toBe(
        "Script failed (runtime, line 3): cannot read property 'length' of null\n\nLogs:\n[log] rows [1,2]",
      )
    })

    it("applies the limits of the sandbox it was given", async () => {
      const fileSystem = new RecordingFileSystem()
      const sandbox = new QuickJSSandbox({ timeoutMs: 20 })
      await expect(new ShapeMode({ fileSystem, sandbox }).runScript({ code: "while (true) {}" })).resolves.toBe(
        "Script failed (timeout): The script did not finish within 20ms.",
      )
    })
  })
})
