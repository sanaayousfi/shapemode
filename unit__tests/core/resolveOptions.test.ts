import { describe, expect, it } from "vitest"
import { InMemoryFileSystem } from "../../src/core/FileSystem/InMemoryFileSystem.js"
import { resolveOptions } from "../../src/core/resolveOptions.js"
import { QuickJSSandbox } from "../../src/core/Sandbox/QuickJS/QuickJSSandbox.js"
import { estimateTokens as defaultEstimateTokens } from "../../src/core/utils.js"
import { FakeSandbox, RecordingFileSystem } from "../fixtures.js"

describe("resolveOptions", () => {
  it("fills every default when called with nothing", () => {
    const options = resolveOptions()
    expect(options.threshold).toBe(5000)
    expect(options.maxRatio).toBe(0.5)
    expect(options.estimateTokens).toBe(defaultEstimateTokens)
    expect(options.fileSystem).toBeInstanceOf(InMemoryFileSystem)
    expect(options.sandbox).toBeInstanceOf(QuickJSSandbox)
    expect(options.toolName).toBe("run_script")
    expect(options.storeImages).toBe(true)
  })

  it("fills every default when called with an empty object", () => {
    expect(resolveOptions({}).threshold).toBe(5000)
  })

  it("keeps the values the user gave", () => {
    const fileSystem = new RecordingFileSystem()
    const sandbox = new FakeSandbox(fileSystem)
    const estimateTokens = (): number => 7
    const options = resolveOptions({ fileSystem, sandbox, estimateTokens, threshold: 10, maxRatio: 0.9 })
    expect(options).toMatchObject({ fileSystem, sandbox, estimateTokens, threshold: 10, maxRatio: 0.9 })
  })

  it("keeps a custom tool name", () => {
    expect(resolveOptions({ toolName: "query_results" }).toolName).toBe("query_results")
    expect(resolveOptions({ storeImages: false }).storeImages).toBe(false)
  })

  it("keeps falsy values the user gave", () => {
    expect(resolveOptions({ threshold: 0, maxRatio: 0 })).toMatchObject({ threshold: 0, maxRatio: 0 })
  })

  it("treats an explicit undefined as not given", () => {
    expect(resolveOptions({ threshold: undefined }).threshold).toBe(5000)
  })

  it("builds the default sandbox on the file system it was given", async () => {
    const fileSystem = new RecordingFileSystem()
    await fileSystem.writeFile("tool-results/abc", "[1,2,3]")
    const { sandbox } = resolveOptions({ fileSystem })
    await expect(
      sandbox.run({ code: 'return JSON.parse(await fs.readFile("tool-results/abc")).length' }),
    ).resolves.toEqual({
      ok: true,
      result: "3",
      logs: [],
    })
  })

  it("builds the default sandbox on the default file system", async () => {
    const { fileSystem, sandbox } = resolveOptions()
    await fileSystem.writeFile("tool-results/abc", "[1,2,3]")
    await expect(sandbox.run({ code: 'return (await fs.readdir("tool-results")).length' })).resolves.toMatchObject({
      result: "1",
    })
  })

  it("creates a new default file system on every call", () => {
    expect(resolveOptions().fileSystem).not.toBe(resolveOptions().fileSystem)
  })

  it("does not modify the object it was given", () => {
    const input = { threshold: 5 }
    resolveOptions(input)
    expect(input).toEqual({ threshold: 5 })
  })
})
