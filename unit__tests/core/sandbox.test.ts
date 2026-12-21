import { describe, expect, it } from "vitest"
import { InProcessSandbox } from "../../src/core/InProcessSandbox.js"
import type { SandboxLimits, SandboxResult } from "../../src/core/types.js"

const stored: Record<string, string> = {
  invoices: JSON.stringify([
    { id: "inv_1", status: "open", customerId: "cus_1" },
    { id: "inv_2", status: "closed", customerId: "cus_2" },
    { id: "inv_3", status: "open", customerId: "cus_2" },
  ]),
  customers: JSON.stringify([
    { id: "cus_1", country: "FR" },
    { id: "cus_2", country: "MA" },
  ]),
}

/** Runs a script against the stored results above. Unknown ids reject, like `ShapeMode` does. */
async function run(code: string, limits: SandboxLimits = { timeoutMs: 1000 }): Promise<SandboxResult> {
  const getData = async (id: string): Promise<string> => {
    const json = stored[id]
    if (json === undefined) {
      throw new Error(`No stored result with id "${id}".`)
    }
    return json
  }
  return new InProcessSandbox().run({ code, getData, limits })
}

describe("InProcessSandbox", () => {
  describe("output", () => {
    it.each([
      ["a number", "return 1 + 1", "2"],
      ["a string", 'return "hello"', '"hello"'],
      ["a boolean", "return true", "true"],
      ["null", "return null", "null"],
      ["an array", "return [1, 2]", "[1,2]"],
      ["an object", "return { count: 3 }", '{"count":3}'],
    ])("returns %s as JSON text", async (_label, code, json) => {
      await expect(run(code)).resolves.toEqual({ ok: true, json, logs: [] })
    })

    it("accepts several statements", async () => {
      const code = "const a = 2\nconst b = 3\nreturn a * b"
      await expect(run(code)).resolves.toMatchObject({ ok: true, json: "6" })
    })

    it("accepts await anywhere in the body", async () => {
      await expect(run("return await Promise.resolve(7)")).resolves.toMatchObject({ ok: true, json: "7" })
    })
  })

  describe("get_data", () => {
    it("gives the script a stored result, parsed", async () => {
      const code = 'const invoices = await get_data("invoices")\nreturn invoices.length'
      await expect(run(code)).resolves.toMatchObject({ ok: true, json: "3" })
    })

    it("lets one script combine several results", async () => {
      const code = `
        const invoices = await get_data("invoices")
        const customers = await get_data("customers")
        const moroccan = new Set(customers.filter((c) => c.country === "MA").map((c) => c.id))
        return invoices.filter((invoice) => moroccan.has(invoice.customerId)).map((invoice) => invoice.id)
      `
      await expect(run(code)).resolves.toMatchObject({ ok: true, json: '["inv_2","inv_3"]' })
    })

    it("gives a fresh copy on every read, so a script can't alter what is stored", async () => {
      const code = `
        const first = await get_data("invoices")
        first.length = 0
        return (await get_data("invoices")).length
      `
      await expect(run(code)).resolves.toMatchObject({ ok: true, json: "3" })
      expect(JSON.parse(stored.invoices ?? "")).toHaveLength(3)
    })

    it("reports an unknown id as a runtime failure, with the message meant for the model", async () => {
      await expect(run('return await get_data("nope")')).resolves.toEqual({
        ok: false,
        error: { kind: "runtime", message: 'No stored result with id "nope".' },
        logs: [],
      })
    })

    it("lets the script catch an unknown id and carry on", async () => {
      const code = 'try { await get_data("nope") } catch { return "fallback" }'
      await expect(run(code)).resolves.toMatchObject({ ok: true, json: '"fallback"' })
    })
  })

  describe("failures", () => {
    it("reports a syntax error without running anything", async () => {
      const result = await run('console.log("ran"); return (')
      expect(result).toMatchObject({ ok: false, error: { kind: "syntax" }, logs: [] })
    })

    it("reports a thrown error", async () => {
      await expect(run('throw new Error("boom")')).resolves.toEqual({
        ok: false,
        error: { kind: "runtime", message: "boom" },
        logs: [],
      })
    })

    it("reports a mistake in the script", async () => {
      const result = await run("return missing.length")
      expect(result).toMatchObject({ ok: false, error: { kind: "runtime", message: "missing is not defined" } })
    })

    it("reports a thrown value that is not an error", async () => {
      await expect(run('throw "just a string"')).resolves.toMatchObject({
        ok: false,
        error: { kind: "runtime", message: "just a string" },
      })
    })

    it.each([
      ["nothing", "const a = 1"],
      ["undefined", "return undefined"],
      ["a function", "return () => 1"],
      ["a circular object", "const a = {}\na.self = a\nreturn a"],
      ["a BigInt", "return 10n"],
    ])("reports a script that returns %s", async (_label, code) => {
      await expect(run(code)).resolves.toEqual({
        ok: false,
        error: { kind: "not_serializable", message: "The script must `return` a JSON value." },
        logs: [],
      })
    })
  })

  describe("timeout", () => {
    it("stops waiting for a script that takes too long", async () => {
      const result = await run("await new Promise((resolve) => setTimeout(resolve, 5000))\nreturn 1", { timeoutMs: 20 })
      expect(result).toEqual({
        ok: false,
        error: { kind: "timeout", message: "The script did not finish within 20ms." },
        logs: [],
      })
    })

    it("lets a script that finishes in time through", async () => {
      const code = "await new Promise((resolve) => setTimeout(resolve, 5))\nreturn 1"
      await expect(run(code, { timeoutMs: 1000 })).resolves.toMatchObject({ ok: true, json: "1" })
    })

    it("waits as long as needed when there is no timeout", async () => {
      const code = "await new Promise((resolve) => setTimeout(resolve, 30))\nreturn 1"
      await expect(run(code, {})).resolves.toMatchObject({ ok: true, json: "1" })
    })
  })

  describe("logs", () => {
    it("collects what the script prints, in order", async () => {
      const code =
        'console.log("one")\nconsole.info("two")\nconsole.warn("three")\nconsole.error("four")\nconsole.debug("five")\nreturn 1'
      await expect(run(code)).resolves.toEqual({ ok: true, json: "1", logs: ["one", "two", "three", "four", "five"] })
    })

    it("prints strings as they are and everything else as JSON", async () => {
      const code = 'console.log("count", 3, { a: 1 }, [true], null)\nreturn 1'
      await expect(run(code)).resolves.toMatchObject({ logs: ['count 3 {"a":1} [true] null'] })
    })

    it("keeps the logs printed before a failure", async () => {
      const result = await run('console.log("before")\nthrow new Error("boom")')
      expect(result).toMatchObject({ ok: false, logs: ["before"] })
    })

    it("keeps separate logs for separate runs", async () => {
      const sandbox = new InProcessSandbox()
      const getData = async (): Promise<string> => "[]"
      const first = await sandbox.run({ code: 'console.log("first")\nreturn 1', getData, limits: {} })
      const second = await sandbox.run({ code: "return 2", getData, limits: {} })
      expect(first.logs).toEqual(["first"])
      expect(second.logs).toEqual([])
    })
  })

  describe("what the script can reach", () => {
    it("does not see the sandbox's own variables", async () => {
      const code = "return [typeof input, typeof logs, typeof script, typeof getData]"
      await expect(run(code)).resolves.toMatchObject({ json: '["undefined","undefined","undefined","undefined"]' })
    })

    it("is NOT isolated from the host process: this is why it must be replaced", async () => {
      const code = "return [typeof process.env, typeof globalThis.fetch]"
      await expect(run(code)).resolves.toMatchObject({ ok: true, json: '["object","function"]' })
    })
  })
})
