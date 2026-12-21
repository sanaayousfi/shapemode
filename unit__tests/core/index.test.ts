import { describe, expect, it } from "vitest"
import * as core from "../../src/core/index.js"
import { ShapeMode } from "../../src/core/ShapeMode.js"

describe("shapemode entry point", () => {
  it("exports exactly the public API", () => {
    expect(Object.keys(core).sort()).toEqual(["GET_DATA_FUNCTION_NAME", "ShapeMode"])
    expect(core.GET_DATA_FUNCTION_NAME).toBe("get_data")
    expect(core.ShapeMode).toBe(ShapeMode)
  })
})
