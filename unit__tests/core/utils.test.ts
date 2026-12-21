import { describe, expect, it } from "vitest"
import { estimateTokens, getId, getRatio, isObjectOrArray, tryParseJson } from "../../src/core/utils.js"

describe("tryParseJson", () => {
  it("parses JSON text", () => {
    expect(tryParseJson('{"a":[1,2]}')).toEqual({ a: [1, 2] })
    expect(tryParseJson("[1]")).toEqual([1])
    expect(tryParseJson("12")).toBe(12)
    expect(tryParseJson("true")).toBe(true)
    expect(tryParseJson("null")).toBeNull()
    expect(tryParseJson('"quoted"')).toBe("quoted")
  })

  it("returns undefined for text that is not JSON", () => {
    expect(tryParseJson("plain text")).toBeUndefined()
    expect(tryParseJson("{broken")).toBeUndefined()
    expect(tryParseJson("")).toBeUndefined()
    expect(tryParseJson("undefined")).toBeUndefined()
  })
})

describe("isObjectOrArray", () => {
  it("accepts objects and arrays, empty or not", () => {
    expect(isObjectOrArray({ a: 1 })).toBe(true)
    expect(isObjectOrArray({})).toBe(true)
    expect(isObjectOrArray([1])).toBe(true)
    expect(isObjectOrArray([])).toBe(true)
  })

  it.each([
    ["a string", "text"],
    ["a number", 12],
    ["a boolean", true],
    ["null", null],
    ["undefined", undefined],
  ])("rejects %s", (_label, value) => {
    expect(isObjectOrArray(value)).toBe(false)
  })
})

describe("getId", () => {
  it("returns a UUID v4", () => {
    expect(getId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it("returns a different id on every call", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => getId()))
    expect(ids.size).toBe(1000)
  })
})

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

describe("getRatio", () => {
  it("divides the schema length by the value length", () => {
    expect(getRatio("x".repeat(10), "x".repeat(100))).toBe(0.1)
    expect(getRatio("abc", "abc")).toBe(1)
  })

  it("is above 1 when the schema is longer than the value", () => {
    expect(getRatio("x".repeat(30), "x".repeat(10))).toBe(3)
  })

  it("is 0 for an empty schema", () => {
    expect(getRatio("", "value")).toBe(0)
  })

  it("returns 0 for an empty value, to avoid dividing by zero", () => {
    expect(getRatio("schema", "")).toBe(0)
  })
})
