import { afterEach, describe, expect, it, vi } from "vitest"
import { JqRunner } from "../../src/core/Jq/JqRunner.js"

const invoices = JSON.stringify([
  { id: "inv_1", status: "open", total: 10, note: "first" },
  { id: "inv_2", status: "closed", total: 20, note: "second" },
  { id: "inv_3", status: "open", total: 30, note: "third" },
])

const jq = new JqRunner()

describe("JqRunner", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps the rows and the fields the filter asks for", async () => {
    const filter = '[.[] | select(.status == "open") | {id, total}]'
    await expect(jq.apply(invoices, filter)).resolves.toBe('[{"id":"inv_1","total":10},{"id":"inv_3","total":30}]')
  })

  it("returns a single value as it is, not in a list", async () => {
    await expect(jq.apply(invoices, "length")).resolves.toBe("3")
    await expect(jq.apply(invoices, ".[0].note")).resolves.toBe('"first"')
  })

  it("returns the whole result for the identity filter", async () => {
    await expect(jq.apply(invoices, ".")).resolves.toBe(invoices)
  })

  it("keeps a string with a line break on one line", async () => {
    await expect(jq.apply('{"text":"a\\nb"}', ".text")).resolves.toBe('"a\\nb"')
  })

  it("reports a filter that is not valid jq, with where", async () => {
    await expect(jq.apply(invoices, ".[0] |")).rejects.toThrow(
      /^The jq filter failed\. jq: error: syntax error, .* line 1, column 6/,
    )
  })

  it("reports a filter that fails on the data", async () => {
    await expect(jq.apply(invoices, ".[0].id.nope")).rejects.toThrow(
      'The jq filter failed. jq: error (at /dev/stdin:0): Cannot index string with string ("nope")',
    )
  })

  it("refuses a filter that produces several values", async () => {
    await expect(jq.apply(invoices, ".[]")).rejects.toThrow(
      "The jq filter must produce exactly one value. To return several, wrap the filter in [ ].",
    )
  })

  it("refuses a filter that produces nothing", async () => {
    await expect(jq.apply(invoices, "empty")).rejects.toThrow("The jq filter must produce exactly one value.")
  })

  it("reports a filter that runs out of memory, and works again afterwards", async () => {
    await expect(jq.apply(invoices, 'reduce range(40) as $i ("x"; . + .) | length')).rejects.toThrow(
      "The jq filter ran out of memory: jq stops at 256 MiB.",
    )
    await expect(jq.apply(invoices, "length")).resolves.toBe("3")
  })

  it("stops a filter that never finishes", async () => {
    const started = Date.now()
    await expect(jq.apply(invoices, "def loop: loop; loop", 200)).rejects.toThrow(
      "The jq filter did not finish within 200ms.",
    )
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it("stops a filter that never stops producing values", async () => {
    await expect(jq.apply(invoices, "repeat(.)", 200)).rejects.toThrow("did not finish within 200ms")
  })

  it("leaves a filter that finishes in time alone", async () => {
    await expect(jq.apply(invoices, "length", 5000)).resolves.toBe("3")
  })

  it("runs four filters at once at most: the others wait for their turn", async () => {
    const six = await Promise.all(Array.from({ length: 6 }, () => jq.apply(invoices, "length")))
    expect(six).toEqual(["3", "3", "3", "3", "3", "3"])
    await expect(jq.apply(invoices, "length")).resolves.toBe("3")
  })

  it("lets a waiting filter in as soon as a running one is stopped by its timeout", async () => {
    const stuck = Array.from({ length: 4 }, () => jq.apply(invoices, "def loop: loop; loop", 200))
    const waiting = jq.apply(invoices, "length")
    const settled = await Promise.allSettled(stuck)
    expect(settled.map((filter) => filter.status)).toEqual(["rejected", "rejected", "rejected", "rejected"])
    await expect(waiting).resolves.toBe("3")
  })

  describe("when the script that asked is over", () => {
    const stopped = "The jq filter was stopped: the script is over."

    it("does not start a filter", async () => {
      await expect(jq.apply(invoices, "length", 5000, AbortSignal.abort())).rejects.toThrow(stopped)
    })

    it("stops a filter that is running, long before its timeout", async () => {
      const script = new AbortController()
      const filter = jq.apply(invoices, "def loop: loop; loop", 30000, script.signal)
      const start = Date.now()
      setTimeout(() => script.abort(), 50)
      await expect(filter).rejects.toThrow(stopped)
      expect(Date.now() - start).toBeLessThan(5000)
      await expect(jq.apply(invoices, "length")).resolves.toBe("3")
    })

    it("takes a filter that is waiting out of the line, and the next one still gets its turn", async () => {
      const script = new AbortController()
      const stuck = Array.from({ length: 4 }, () => jq.apply(invoices, "def loop: loop; loop", 300))
      const left = jq.apply(invoices, "length", 5000, script.signal)
      const kept = jq.apply(invoices, "length", 5000, new AbortController().signal)
      script.abort()
      await expect(left).rejects.toThrow(stopped)
      await Promise.allSettled(stuck)
      await expect(kept).resolves.toBe("3")
    })
  })

  it("frees its place when a filter fails or times out", async () => {
    for (let round = 0; round < 5; round++) {
      await expect(jq.apply(invoices, ".[0] |")).rejects.toThrow("The jq filter failed.")
    }
    await expect(jq.apply(invoices, "def loop: loop; loop", 100)).rejects.toThrow("did not finish")
    await expect(jq.apply(invoices, "length")).resolves.toBe("3")
  })

  it("gives a filter nothing of the host to read", async () => {
    vi.stubEnv("SHAPEMODE_SECRET", "do-not-leak")
    await expect(jq.apply(invoices, '$ENV | has("SHAPEMODE_SECRET")')).resolves.toBe("false")
    await expect(jq.apply(invoices, 'include "anything"; .')).rejects.toThrow("module not found")
    vi.unstubAllEnvs()
  })

  it("runs as many filters at once as it was built for", async () => {
    const one = new JqRunner(1)
    const stuck = one.apply(invoices, "def loop: loop; loop", 300)
    const waiting = one.apply(invoices, "length", 5000, AbortSignal.timeout(50))
    await expect(waiting).rejects.toThrow("The jq filter was stopped: the script is over.")
    await expect(stuck).rejects.toThrow("did not finish within 300ms")
  })
})
