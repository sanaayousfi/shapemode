import { describe, expect, it } from "vitest"
import { sandboxFailures } from "../../src/core/Sandbox/failures.js"
import { resolveSandboxLimits } from "../../src/core/Sandbox/limits.js"

describe("resolveSandboxLimits", () => {
  it("gives a script 30 seconds and no memory cap when no limit is given", () => {
    const defaults = { timeoutMs: 30000, memoryBytes: Number.POSITIVE_INFINITY }
    expect(resolveSandboxLimits()).toEqual(defaults)
    expect(resolveSandboxLimits({})).toEqual(defaults)
  })

  it("keeps the default of the limit that was not given", () => {
    expect(resolveSandboxLimits({ memoryBytes: 1024 })).toEqual({ timeoutMs: 30000, memoryBytes: 1024 })
    expect(resolveSandboxLimits({ timeoutMs: 0 })).toEqual({ timeoutMs: 0, memoryBytes: Number.POSITIVE_INFINITY })
  })
})

describe("sandboxFailures", () => {
  it("words the failures every sandbox shares, with its own timeout", () => {
    expect(sandboxFailures(50)).toEqual({
      timedOut: { kind: "timeout", message: "The script did not finish within 50ms." },
      outOfMemory: { kind: "memory", message: "The script ran out of memory." },
      notSerializable: { kind: "not_serializable", message: "The returned value can't be written as JSON." },
      binary: { kind: "not_serializable", message: "Binary data can't be returned: return text or a JSON value." },
      neverSettles: { kind: "runtime", message: "The script awaits a promise that never settles." },
    })
  })
})
