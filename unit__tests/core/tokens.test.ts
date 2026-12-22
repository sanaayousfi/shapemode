import { describe, expect, it } from "vitest"
import { estimateTokens } from "../../src/core/tokens.js"

describe("estimateTokens", () => {
  it("counts one token per three characters", () => {
    expect(estimateTokens("abc")).toBe(1)
    expect(estimateTokens("abcdef")).toBe(2)
  })

  it("rounds up", () => {
    expect(estimateTokens("a")).toBe(1)
    expect(estimateTokens("abcd")).toBe(2)
  })

  it("returns 0 for an empty string", () => {
    expect(estimateTokens("")).toBe(0)
  })
})
