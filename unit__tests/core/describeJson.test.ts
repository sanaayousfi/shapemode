import { describe, expect, it } from "vitest"
import { describeJson, getRatio, isObjectOrArray, tryParseJson } from "../../src/core/describeJson.js"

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

describe("describeJson", () => {
  const rows = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ id: i, status: "open" })))

  it("describes an object or an array by its schema", () => {
    expect(describeJson(rows, 0.5)).toEqual({
      described: true,
      schema: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "integer" }, status: { type: "string" } },
          required: ["id", "status"],
        },
      },
    })
  })

  it.each(["not json", '"text"', "12", "null", "true"])("has nothing to say about %s", (text) => {
    expect(describeJson(text, 0.5)).toEqual({ described: false, reason: "not_object_or_array" })
  })

  it("has nothing to say when the schema doesn't save enough", () => {
    expect(describeJson(rows, 0.01)).toEqual({ described: false, reason: "schema_too_large" })
    expect(describeJson('{"a":1}', 0.5)).toEqual({ described: false, reason: "schema_too_large" })
  })
})
