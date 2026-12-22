import { describe, expect, it } from "vitest"
import * as core from "../../src/core/index.js"
import { ShapeMode } from "../../src/core/ShapeMode.js"

describe("shapemode entry point", () => {
  it("exports exactly the public API", () => {
    expect(Object.keys(core).sort()).toEqual([
      "AccessGate",
      "FeatureSet",
      "FileSystemError",
      "InMemoryFileSystem",
      "JqRunner",
      "QuickJSSandbox",
      "ScopedFileSystem",
      "ShapeMode",
      "jqFeature",
      "resolveSandboxLimits",
      "sandboxFailures",
    ])
    expect(core.ShapeMode).toBe(ShapeMode)
  })
})
