import { describe, expect, it } from "vitest"
import { InMemoryStore } from "../../src/core/InMemoryStore.js"
import { InProcessSandbox } from "../../src/core/InProcessSandbox.js"
import { resolveOptions } from "../../src/core/resolveOptions.js"
import { estimateTokens as defaultEstimateTokens } from "../../src/core/utils.js"
import { FakeSandbox, RecordingStore } from "../fixtures.js"

describe("resolveOptions", () => {
  it("fills every default when called with nothing", () => {
    const options = resolveOptions()
    expect(options.threshold).toBe(2000)
    expect(options.maxRatio).toBe(0.5)
    expect(options.estimateTokens).toBe(defaultEstimateTokens)
    expect(options.store).toBeInstanceOf(InMemoryStore)
    expect(options.sandbox).toBeInstanceOf(InProcessSandbox)
    expect(options.sandboxLimits).toEqual({ timeoutMs: 30000, memoryBytes: undefined })
    expect(options.toolName).toBe("run_script")
  })

  it("fills every default when called with an empty object", () => {
    expect(resolveOptions({}).threshold).toBe(2000)
  })

  it("keeps the values the user gave", () => {
    const store = new RecordingStore()
    const sandbox = new FakeSandbox()
    const estimateTokens = (): number => 7
    const options = resolveOptions({ store, sandbox, estimateTokens, threshold: 10, maxRatio: 0.9 })
    expect(options).toMatchObject({ store, sandbox, estimateTokens, threshold: 10, maxRatio: 0.9 })
  })

  it("keeps a custom tool name", () => {
    expect(resolveOptions({ toolName: "query_results" }).toolName).toBe("query_results")
  })

  it("keeps falsy values the user gave", () => {
    expect(resolveOptions({ threshold: 0, maxRatio: 0 })).toMatchObject({ threshold: 0, maxRatio: 0 })
  })

  it("treats an explicit undefined as not given", () => {
    expect(resolveOptions({ threshold: undefined }).threshold).toBe(2000)
  })

  it("keeps the default timeout when only a memory cap is given", () => {
    expect(resolveOptions({ sandboxLimits: { memoryBytes: 1024 } }).sandboxLimits).toEqual({
      timeoutMs: 30000,
      memoryBytes: 1024,
    })
  })

  it("keeps a custom timeout, including 0", () => {
    expect(resolveOptions({ sandboxLimits: { timeoutMs: 500 } }).sandboxLimits.timeoutMs).toBe(500)
    expect(resolveOptions({ sandboxLimits: { timeoutMs: 0 } }).sandboxLimits.timeoutMs).toBe(0)
  })

  it("creates a new default store on every call", () => {
    expect(resolveOptions().store).not.toBe(resolveOptions().store)
  })

  it("does not modify the object it was given", () => {
    const input = { threshold: 5 }
    resolveOptions(input)
    expect(input).toEqual({ threshold: 5 })
  })
})
