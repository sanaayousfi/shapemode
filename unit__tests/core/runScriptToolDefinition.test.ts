import { describe, expect, it } from "vitest"
import {
  DEFAULT_RUN_SCRIPT_TOOL_NAME,
  GET_DATA_FUNCTION_NAME,
  getRunScriptToolDefinition,
} from "../../src/core/runScriptToolDefinition.js"

describe("getRunScriptToolDefinition", () => {
  it("defaults to run_script", () => {
    expect(DEFAULT_RUN_SCRIPT_TOOL_NAME).toBe("run_script")
  })

  it("names the data getter get_data", () => {
    expect(GET_DATA_FUNCTION_NAME).toBe("get_data")
  })

  it("holds a definition only, with no handler", () => {
    expect(Object.keys(getRunScriptToolDefinition("run_script")).sort()).toEqual(["description", "name", "schema"])
  })

  it("uses the name it is given", () => {
    expect(getRunScriptToolDefinition("query_results").name).toBe("query_results")
  })

  it("explains get_data, async and the return rule to the model", () => {
    const { description } = getRunScriptToolDefinition("run_script")
    expect(description).toContain("await get_data(id)")
    expect(description).toContain("async function")
    expect(description).toContain("`return`")
  })

  it("accepts code", () => {
    const input = { code: 'return (await get_data("abc")).length' }
    expect(getRunScriptToolDefinition("run_script").schema.parse(input)).toEqual(input)
  })

  it.each([
    ["missing code", {}],
    ["non-string code", { code: 1 }],
  ])("rejects %s", (_label, input) => {
    expect(getRunScriptToolDefinition("run_script").schema.safeParse(input).success).toBe(false)
  })
})
