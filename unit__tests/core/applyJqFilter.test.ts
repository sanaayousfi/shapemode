import { afterEach, describe, expect, it, vi } from "vitest"
import { applyJqFilter } from "../../src/core/JQFilter/applyJqFilter.js"

const invoices = JSON.stringify([
  { id: "inv_1", status: "open", total: 10, note: "first" },
  { id: "inv_2", status: "closed", total: 20, note: "second" },
  { id: "inv_3", status: "open", total: 30, note: "third" },
])

describe("applyJqFilter", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps the rows and the fields the filter asks for", async () => {
    const filter = '[.[] | select(.status == "open") | {id, total}]'
    await expect(applyJqFilter(invoices, filter)).resolves.toBe('[{"id":"inv_1","total":10},{"id":"inv_3","total":30}]')
  })

  it("returns a single value as it is, not in a list", async () => {
    await expect(applyJqFilter(invoices, "length")).resolves.toBe("3")
    await expect(applyJqFilter(invoices, ".[0].note")).resolves.toBe('"first"')
  })

  it("returns the whole result for the identity filter", async () => {
    await expect(applyJqFilter(invoices, ".")).resolves.toBe(invoices)
  })

  it("keeps a string with a line break on one line", async () => {
    await expect(applyJqFilter('{"text":"a\\nb"}', ".text")).resolves.toBe('"a\\nb"')
  })

  it("reports a filter that is not valid jq, with where", async () => {
    await expect(applyJqFilter(invoices, ".[0] |")).rejects.toThrow(
      /^The jq filter failed\. jq: error: syntax error, .* line 1, column 6/,
    )
  })

  it("reports a filter that fails on the data", async () => {
    await expect(applyJqFilter(invoices, ".[0].id.nope")).rejects.toThrow(
      'The jq filter failed. jq: error (at /dev/stdin:0): Cannot index string with string ("nope")',
    )
  })

  it("refuses a filter that produces several values", async () => {
    await expect(applyJqFilter(invoices, ".[]")).rejects.toThrow(
      "The jq filter must produce exactly one value. To return several, wrap the filter in [ ].",
    )
  })

  it("refuses a filter that produces nothing", async () => {
    await expect(applyJqFilter(invoices, "empty")).rejects.toThrow("The jq filter must produce exactly one value.")
  })

  it("reports a filter that runs out of memory, and works again afterwards", async () => {
    await expect(applyJqFilter(invoices, 'reduce range(40) as $i ("x"; . + .) | length')).rejects.toThrow(
      "The jq filter ran out of memory: jq stops at 256 MiB.",
    )
    await expect(applyJqFilter(invoices, "length")).resolves.toBe("3")
  })

  it("stops a filter that never finishes", async () => {
    const started = Date.now()
    await expect(applyJqFilter(invoices, "def loop: loop; loop", 200)).rejects.toThrow(
      "The jq filter did not finish within 200ms.",
    )
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it("stops a filter that never stops producing values", async () => {
    await expect(applyJqFilter(invoices, "repeat(.)", 200)).rejects.toThrow("did not finish within 200ms")
  })

  it("leaves a filter that finishes in time alone", async () => {
    await expect(applyJqFilter(invoices, "length", 5000)).resolves.toBe("3")
  })

  it("runs four filters at once at most, and takes new ones once they are done", async () => {
    const five = await Promise.allSettled(Array.from({ length: 5 }, () => applyJqFilter(invoices, "length")))
    expect(five.map((filter) => filter.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "rejected",
    ])
    expect(five[4]).toMatchObject({
      reason: new Error("Too many jq filters at once: 4 at most. Await one before starting the next."),
    })
    await expect(applyJqFilter(invoices, "length")).resolves.toBe("3")
  })

  it("frees its place when a filter fails or times out", async () => {
    for (let round = 0; round < 5; round++) {
      await expect(applyJqFilter(invoices, ".[0] |")).rejects.toThrow("The jq filter failed.")
    }
    await expect(applyJqFilter(invoices, "def loop: loop; loop", 100)).rejects.toThrow("did not finish")
    await expect(applyJqFilter(invoices, "length")).resolves.toBe("3")
  })

  it("gives a filter nothing of the host to read", async () => {
    vi.stubEnv("SHAPEMODE_SECRET", "do-not-leak")
    await expect(applyJqFilter(invoices, '$ENV | has("SHAPEMODE_SECRET")')).resolves.toBe("false")
    await expect(applyJqFilter(invoices, 'include "anything"; .')).rejects.toThrow("module not found")
    vi.unstubAllEnvs()
  })
})
