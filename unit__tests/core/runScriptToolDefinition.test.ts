import { describe, expect, it } from "vitest"
import { FeatureSet } from "../../src/core/Features/FeatureSet.js"
import { AccessGate } from "../../src/core/FileSystem/AccessGate.js"
import { InMemoryFileSystem } from "../../src/core/FileSystem/InMemoryFileSystem.js"
import type { FileSystem } from "../../src/core/FileSystem/types.js"
import { DEFAULT_RUN_SCRIPT_TOOL_NAME, getRunScriptToolDefinition } from "../../src/core/runScriptToolDefinition.js"

const fileSystem = new InMemoryFileSystem()

/** The features a script has when none is added. */
const { list: features } = new FeatureSet(new AccessGate(fileSystem))

/** The same file system, with other directory names. */
function withDirectories(resultsDir: string, writeDir?: string): FileSystem {
  return Object.assign(new InMemoryFileSystem(), { resultsDir, writeDir })
}

describe("getRunScriptToolDefinition", () => {
  it("defaults to run_script", () => {
    expect(DEFAULT_RUN_SCRIPT_TOOL_NAME).toBe("run_script")
  })

  it("holds a definition only, with no handler", () => {
    const definition = getRunScriptToolDefinition("run_script", fileSystem, features)
    expect(Object.keys(definition).sort()).toEqual(["description", "name", "schema"])
  })

  it("uses the name it is given", () => {
    expect(getRunScriptToolDefinition("query_results", fileSystem, features).name).toBe("query_results")
  })

  it("explains async and where the results are to the model", () => {
    const { description } = getRunScriptToolDefinition("run_script", fileSystem, features)
    expect(description).toContain("async function")
    expect(description).toContain("read-only files in tool-results")
    expect(description).toContain('JSON.parse(await fs.readFile("tool-results/<id>", "utf8"))')
  })

  it("shows a path that has the shape of the ones the model is given", () => {
    const { description, schema } = getRunScriptToolDefinition("run_script", fileSystem, features)
    const example = schema.shape.code.description
    expect(example).toContain('fs.readFile("tool-results/<id>", "utf8")')
    expect(`${description}${example}`).not.toContain("<id>.json")
    expect(`${description}${example}`).not.toContain('"/tool-results')
  })

  it("names the directories of the file system it is given", () => {
    const { description, schema } = getRunScriptToolDefinition("run_script", withDirectories("data", "notes"), features)
    expect(description).toContain('fs.readFile("data/<id>", "utf8")')
    expect(description).toContain('fs.writeFile("notes/open.json"')
    expect(schema.shape.code.description).toContain('fs.readFile("data/<id>", "utf8")')
    expect(description).not.toContain("tool-results")
    expect(description).not.toContain("scratch")
  })

  it("says where a script can write when the file system has a write directory", () => {
    const { description } = getRunScriptToolDefinition("run_script", fileSystem, features)
    expect(description).toContain(
      'A script can keep files for later scripts in scratch: `await fs.writeFile("scratch/open.json"',
    )
  })

  it("says nothing about writing when the file system has no write directory", () => {
    const { description } = getRunScriptToolDefinition("run_script", withDirectories("tool-results"), features)
    expect(description).not.toContain("keep files for later scripts")
    expect(description).not.toContain("undefined")
    expect(description).toContain("read-only files in tool-results")
  })

  it("lists every call a script has, and no other", () => {
    const { description } = getRunScriptToolDefinition("run_script", fileSystem, features)
    for (const call of [
      "readFile(path, encoding)",
      "writeFile(path, data, encoding)",
      "readdir(path)",
      "stat(path)",
      "unlink(path)",
      "createReadStream(path, options)",
    ]) {
      expect(description).toContain(call)
    }
    expect(description).toContain("asynchronous")
  })

  it("names the encodings, and what a file that is not text is read as", () => {
    const { description } = getRunScriptToolDefinition("run_script", fileSystem, features)
    for (const said of [
      "works as in Node",
      'The encoding is "utf8" or "base64"',
      "Without one, `readFile` returns a Buffer",
      "`Buffer.from`",
      "`buffer.toString(encoding)`",
    ]) {
      expect(description).toContain(said)
    }
  })

  it("shows how to read a file that is too large to load", () => {
    const { description } = getRunScriptToolDefinition("run_script", fileSystem, features)
    expect(description).toContain(
      "for await (const chunk of fs.createReadStream(path, { encoding, start, end, highWaterMark }))",
    )
  })

  it("explains the jq filter to the model", () => {
    const { description } = getRunScriptToolDefinition("run_script", fileSystem, features)
    expect(description).toContain("await jq(path, filter)")
    expect(description).toContain("jq filter")
    expect(description).toContain("exactly one value")
  })

  it("says what a script can return, and how it comes back", () => {
    const { description } = getRunScriptToolDefinition("run_script", fileSystem, features)
    expect(description).toContain("It can return a value or not")
    expect(description).toContain("a returned string comes back as it is, anything else as JSON")
  })

  it("says that what the script prints comes back", () => {
    expect(getRunScriptToolDefinition("run_script", fileSystem, features).description).toContain("console.log")
  })

  it("accepts code", () => {
    const input = { code: 'return (await fs.readFile("tool-results/abc")).length' }
    expect(getRunScriptToolDefinition("run_script", fileSystem, features).schema.parse(input)).toEqual(input)
  })

  it.each([
    ["missing code", {}],
    ["non-string code", { code: 1 }],
  ])("rejects %s", (_label, input) => {
    expect(getRunScriptToolDefinition("run_script", fileSystem, features).schema.safeParse(input).success).toBe(false)
  })
})
