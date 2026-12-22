import { describe, expect, it } from "vitest"
import type { Feature } from "../../src/core/Features/Feature.js"
import { FeatureSet } from "../../src/core/Features/FeatureSet.js"
import { AccessGate } from "../../src/core/FileSystem/AccessGate.js"
import { InMemoryFileSystem } from "../../src/core/FileSystem/InMemoryFileSystem.js"
import type { FileSystem } from "../../src/core/FileSystem/types.js"
import { QuickJSSandbox } from "../../src/core/Sandbox/QuickJS/QuickJSSandbox.js"
import type { SandboxLimits, SandboxResult } from "../../src/core/Sandbox/types.js"

const invoices = JSON.stringify([
  { id: "inv_1", status: "open", customerId: "cus_1" },
  { id: "inv_2", status: "closed", customerId: "cus_2" },
  { id: "inv_3", status: "open", customerId: "cus_2" },
])
const stored: Record<string, string> = {
  "tool-results/invoices.json": invoices,
  "tool-results/customers.json": JSON.stringify([
    { id: "cus_1", country: "FR" },
    { id: "cus_2", country: "MA" },
  ]),
  "scratch/old.json": "[]",
}

/** What a test can replace in the file system. Its `readFile` can answer with text. */
type Replaced = Partial<Omit<FileSystem, "readFile">> & {
  readFile?: (path: string) => Promise<string | Uint8Array>
}

/**
 * The files of these tests: an in-memory file system holding the files above. Every call that is not
 * a read is recorded with its arguments, as the file system received them. A test can replace any call.
 */
function fileSystem(replaced: Replaced = {}, calls: unknown[][] = []): FileSystem {
  const files = new InMemoryFileSystem()
  for (const [path, content] of Object.entries(stored)) {
    void files.writeFile(path, content)
  }
  const recorded: Partial<FileSystem> = {}
  for (const name of ["writeFile", "readdir", "stat", "unlink"] as const) {
    const call = files[name].bind(files) as (...args: string[]) => Promise<unknown>
    recorded[name] = ((...args: string[]) => {
      calls.push([name, ...args])
      return call(...args)
    }) as never
  }

  /**
   * A test that replaces `readFile` can answer with text: it's turned into bytes here, as a file system would.
   */
  const { readFile, ...others } = replaced
  const reading: Partial<FileSystem> =
    readFile === undefined
      ? {}
      : {
          readFile: async (path: string): Promise<Uint8Array> => {
            const content = await readFile(path)
            return typeof content === "string" ? new TextEncoder().encode(content) : content
          },
        }
  return Object.assign(files, recorded, others, reading)
}

/** Runs a script against the file system above. */
async function run(
  code: string,
  limits: SandboxLimits = { timeoutMs: 1000 },
  replaced: Replaced = {},
  calls: unknown[][] = [],
): Promise<SandboxResult> {
  return new QuickJSSandbox(limits).run({ code }, new FeatureSet(new AccessGate(fileSystem(replaced, calls))))
}

/** Resolves after a while, for the tests where something is slow. */
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const MIB = 1024 * 1024
const timedOut = (timeoutMs: number): SandboxResult => ({
  ok: false,
  error: { kind: "timeout", message: `The script did not finish within ${timeoutMs}ms.` },
  logs: [],
})
const outOfMemory: SandboxResult = {
  ok: false,
  error: { kind: "memory", message: "The script ran out of memory." },
  logs: [],
}

describe("QuickJSSandbox", () => {
  describe("output", () => {
    it.each([
      ["a number", "return 1 + 1", "2"],
      ["a boolean", "return true", "true"],
      ["null", "return null", "null"],
      ["an array", "return [1, 2]", "[1,2]"],
      ["an object", "return { count: 3 }", '{"count":3}'],
    ])("returns %s as JSON text", async (_label, code, json) => {
      await expect(run(code)).resolves.toEqual({ ok: true, result: json, logs: [] })
    })

    it.each([
      ["a word", 'return "hello"', "hello"],
      ["an empty string", 'return ""', ""],
      [
        "text on several lines, with quotes",
        'return ["a \\"quoted\\" line", "another"].join("\\n")',
        'a "quoted" line\nanother',
      ],
      ["JSON the script wrote itself", "return JSON.stringify([{ id: 1 }])", '[{"id":1}]'],
      ["the text of a file", 'return await fs.readFile("scratch/old.json", "utf8")', "[]"],
      ["digits", 'return "42"', "42"],
    ])("returns %s as it is, with no quotes around it", async (_label, code, text) => {
      await expect(run(code)).resolves.toEqual({ ok: true, result: text, logs: [] })
    })

    it.each([
      ["has no return", "const a = 1"],
      ["returns undefined", "return undefined"],
      ["has an empty return", "return"],
      ["is empty", ""],
    ])("lets a script that %s through, with no result", async (_label, code) => {
      const result = await run(code)
      expect(result).toEqual({ ok: true, result: undefined, logs: [] })
      expect("result" in result && result.result).toBeUndefined()
    })

    it("keeps what a script printed when it returns nothing", async () => {
      await expect(run('console.log("saved")')).resolves.toEqual({
        ok: true,
        result: undefined,
        logs: [{ level: "log", content: "saved" }],
      })
    })

    it("accepts several statements", async () => {
      const code = "const a = 2\nconst b = 3\nreturn a * b"
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "6" })
    })

    it("accepts await anywhere in the body", async () => {
      await expect(run("return await Promise.resolve(7)")).resolves.toMatchObject({ ok: true, result: "7" })
    })
  })

  describe("fs", () => {
    it("gives the script the text of a file when it names a text encoding", async () => {
      const code =
        'const text = await fs.readFile("/tool-results/invoices.json", "utf8")\nreturn [typeof text, JSON.parse(text).length]'
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: '["string",3]' })
    })

    it("gives the script a Buffer when it names no encoding, as Node does", async () => {
      const code = `
        const buffer = await fs.readFile("/tool-results/invoices.json")
        return [Buffer.isBuffer(buffer), buffer instanceof Uint8Array, typeof buffer.toString(), JSON.parse(buffer).length]
      `
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: '[true,true,"string",3]' })
    })

    it("takes the encoding a script is used to giving, and ignores it", async () => {
      const code = 'return JSON.parse(await fs.readFile("/tool-results/invoices.json", "utf8")).length'
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "3" })
    })

    it("lets one script combine several results", async () => {
      const code = `
        const invoices = JSON.parse(await fs.readFile("/tool-results/invoices.json"))
        const customers = JSON.parse(await fs.readFile("/tool-results/customers.json"))
        const moroccan = new Set(customers.filter((c) => c.country === "MA").map((c) => c.id))
        return invoices.filter((invoice) => moroccan.has(invoice.customerId)).map((invoice) => invoice.id)
      `
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: '["inv_2","inv_3"]' })
    })

    it("reads several files at the same time", async () => {
      const code =
        'const [a, b] = await Promise.all([fs.readFile("/tool-results/invoices.json"), fs.readFile("/tool-results/customers.json")])\nreturn JSON.parse(a).length + JSON.parse(b).length'
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "5" })
    })

    it("hands what the script writes to the file system, and answers nothing", async () => {
      const calls: unknown[][] = []
      const code = 'return [await fs.writeFile("/scratch/open.json", JSON.stringify([1, 2]))]'
      await expect(run(code, undefined, {}, calls)).resolves.toMatchObject({ ok: true, result: "[null]" })
      expect(calls).toEqual([["writeFile", "scratch/open.json", "[1,2]"]])
    })

    it("lists a folder, sizes a file and deletes one through the file system", async () => {
      const calls: unknown[][] = []
      const code = `
        const names = await fs.readdir("/tool-results")
        const { size } = await fs.stat("/tool-results/invoices.json")
        const deleted = await fs.unlink("/scratch/old.json")
        return [names, size, deleted === undefined]
      `
      await expect(run(code, undefined, {}, calls)).resolves.toMatchObject({
        ok: true,
        result: `[["customers.json","invoices.json"],${invoices.length},true]`,
      })
      expect(calls).toEqual([
        ["readdir", "tool-results"],
        ["stat", "tool-results/invoices.json"],
        ["unlink", "scratch/old.json"],
      ])
    })

    it("gives a fresh copy of the answer on every call", async () => {
      const code =
        'const first = await fs.readdir("/tool-results")\nfirst.length = 0\nreturn (await fs.readdir("/tool-results")).length'
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "2" })
    })

    it("refuses what the Sandbox class refuses, with its message", async () => {
      const calls: unknown[][] = []
      const code = `
        const failures = []
        for (const attempt of [
          () => fs.writeFile("/tool-results/invoices.json", "[]"),
          () => fs.unlink("/tool-results/invoices.json"),
          () => fs.readFile("/etc/passwd"),
          () => fs.readFile("/scratch/../../etc/passwd"),
          () => fs.readFile("scratch\\\\old.json"),
          () => fs.readdir("/etc"),
        ]) {
          try { await attempt() } catch (error) { failures.push(error.message.split(":")[0]) }
        }
        return failures
      `
      await expect(run(code, undefined, {}, calls)).resolves.toMatchObject({
        ok: true,
        result: JSON.stringify([
          "tool-results is read-only",
          "tool-results is read-only",
          "No such file or directory",
          "No such file or directory",
          "Invalid path",
          "No such file or directory",
        ]),
      })
      expect(calls).toEqual([])
    })

    it("writes, lists and reads files in subfolders", async () => {
      const code = `
        await fs.writeFile("/scratch/reports/2026/q1.json", JSON.stringify([1, 2]))
        return [
          await fs.readdir("/scratch"),
          await fs.readdir("/scratch/reports/"),
          JSON.parse(await fs.readFile("scratch/reports/2026/q1.json")).length,
          await jq("scratch/reports/2026/q1.json", "add"),
        ]
      `
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: '[["old.json","reports"],["2026"],2,3]' })
    })

    it("tells the script when it uses a call on the wrong thing", async () => {
      const code = `
        const failures = []
        for (const attempt of [
          () => fs.readFile("/tool-results"),
          () => fs.readdir("/tool-results/invoices.json"),
          () => fs.readFile("/"),
        ]) {
          try { await attempt() } catch (error) { failures.push(error.message) }
        }
        return failures
      `
      await expect(run(code)).resolves.toMatchObject({
        ok: true,
        result: JSON.stringify([
          "tool-results is a directory: use fs.readdir.",
          "tool-results/invoices.json is a file: use fs.readFile.",
          "/ is a directory: use fs.readdir.",
        ]),
      })
    })

    it("reports an unknown file as a runtime failure, with the message meant for the model", async () => {
      await expect(run('return await fs.readFile("/tool-results/nope.json")')).resolves.toEqual({
        ok: false,
        error: {
          kind: "runtime",
          message: "No such file: tool-results/nope.json. It may have expired: call the original tool again.",
          line: 1,
        },
        logs: [],
      })
    })

    it("lets the script catch an unknown file and carry on", async () => {
      const code = 'try { await fs.readFile("/tool-results/nope.json") } catch { return "fallback" }'
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "fallback" })
    })

    it("reports a rejection that is not an error", async () => {
      const readFile = (): Promise<string> => Promise.reject("store is down")
      const result = await run('return await fs.readFile("/tool-results/x.json")', undefined, { readFile })
      expect(result).toMatchObject({ ok: false, error: { kind: "runtime", message: "store is down" } })
    })

    it.each([
      [
        "data that is neither a string nor bytes",
        'fs.writeFile("/scratch/a.json", { a: 1 })',
        "fs.writeFile(path, data, encoding?): data must be a string or bytes (a Uint8Array or an ArrayBuffer).",
      ],
      [
        "missing data",
        'fs.writeFile("/scratch/a.json")',
        "fs.writeFile(path, data, encoding?): data must be a string or bytes (a Uint8Array or an ArrayBuffer).",
      ],
      ["no path", "fs.readFile()", "fs.readFile(path, encoding?): path must be a string."],
      [
        "bytes as a path",
        "fs.readFile(new Uint8Array(2).buffer)",
        "fs.readFile(path, encoding?): path must be a string.",
      ],
      ["a path that is not a string", "fs.readdir(1)", "fs.readdir(path): path must be a string."],
      [
        "a filter that is not a string",
        'jq("/tool-results/invoices.json", { status: "open" })',
        "jq(path, filter): filter must be a string.",
      ],
      [
        "an encoding we don't have",
        'fs.readFile("/tool-results/invoices.json", "latin1")',
        'Unknown encoding: "latin1". Use "utf-8", "base64" or "buffer".',
      ],
      [
        "an encoding we don't have, given as Node takes it",
        'fs.writeFile("/scratch/a.txt", "a", { encoding: "hex" })',
        'Unknown encoding: "hex". Use "utf-8", "base64" or "buffer".',
      ],
    ])("refuses %s, without asking the file system", async (_label, call, message) => {
      const calls: unknown[][] = []
      const readFile = async (path: string): Promise<string> => {
        calls.push(["readFile", path])
        return "1"
      }
      await expect(run(`const a = 1\nreturn await ${call}`, undefined, { readFile }, calls)).resolves.toEqual({
        ok: false,
        error: { kind: "runtime", message, line: 2 },
        logs: [],
      })
      expect(calls).toEqual([])
    })

    it.each(["readFile", "writeFile", "readdir", "stat", "unlink"])(
      "says which call to use in place of fs.%sSync",
      async (name) => {
        await expect(run(`return fs.${name}Sync("/tool-results/invoices.json")`)).resolves.toMatchObject({
          ok: false,
          error: { kind: "runtime", message: `fs.${name}Sync is not available: use await fs.${name} instead.` },
        })
      },
    )

    it.each([
      'require("fs")',
      'require("node:fs")',
      'require("fs/promises")',
      'require("node:fs/promises")',
      "fs.promises",
    ])("gives the same fs through %s", async (access) => {
      const code = `const files = ${access}\nreturn [files === fs, JSON.parse(await files.readFile("/tool-results/invoices.json")).length]`
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "[true,3]" })
    })

    it("has no other module to require", async () => {
      await expect(run('return require("child_process")')).resolves.toMatchObject({
        ok: false,
        error: { kind: "runtime", message: 'Module "child_process" is not available: a script only has fs.' },
      })
    })
  })

  describe("files that are not text", () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255])
    const withLogo = { readFile: async (): Promise<Uint8Array> => png }

    /** What the file system received for the last write, as an array of numbers. */
    const written = (calls: unknown[][]): number[] => {
      const [name, , content] = calls.at(-1) as [string, string, Uint8Array]
      expect(name).toBe("writeFile")
      expect(content).toBeInstanceOf(Uint8Array)
      return [...content]
    }

    it("reads a file as a Uint8Array with the buffer encoding", async () => {
      const code = `
        const bytes = await fs.readFile("tool-results/logo", "buffer")
        return [bytes instanceof Uint8Array, bytes.length, bytes.byteOffset, [...bytes]]
      `
      await expect(run(code, undefined, withLogo)).resolves.toMatchObject({
        ok: true,
        result: JSON.stringify([true, 10, 0, [...png]]),
      })
    })

    it("gives a fresh Uint8Array on every read", async () => {
      const code = `
        const first = await fs.readFile("tool-results/logo", "buffer")
        first[0] = 0
        const second = await fs.readFile("tool-results/logo", "buffer")
        return [first[0], second[0], first.buffer === second.buffer]
      `
      await expect(run(code, undefined, withLogo)).resolves.toMatchObject({ ok: true, result: "[0,137,false]" })
      expect(png[0]).toBe(137)
    })

    it("reads a file as base64 text", async () => {
      await expect(
        run('return await fs.readFile("tool-results/logo", "base64")', undefined, withLogo),
      ).resolves.toEqual({ ok: true, result: "iVBORw0KGgoA/w==", logs: [] })
    })

    it.each([
      ['"utf8"', '"object"'],
      ['{ encoding: "utf-8" }', '"object"'],
      ["{}", '"array"'],
      ["null", '"array"'],
      ["undefined", '"array"'],
      ['"buffer"', '"array"'],
      ['{ encoding: "base64" }', '"string"'],
      ['{ encoding: "buffer" }', '"array"'],
    ])("takes the encoding as Node does: %s", async (encoding, kind) => {
      const code = `
        const content = await fs.readFile("tool-results/invoices.json", ${encoding})
        if (content instanceof Uint8Array) return "array"
        try { return typeof JSON.parse(content) } catch { return typeof content }
      `
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: JSON.parse(kind) })
    })

    it("reads an empty file as an empty Uint8Array", async () => {
      const code =
        'const bytes = await fs.readFile("tool-results/empty", "buffer")\nreturn [bytes instanceof Uint8Array, bytes.length]'
      const readFile = async (): Promise<Uint8Array> => new Uint8Array(0)
      await expect(run(code, undefined, { readFile })).resolves.toMatchObject({ ok: true, result: "[true,0]" })
    })

    it("reads only the bytes of the file when the file system answers with a part of a bigger buffer", async () => {
      const whole = new Uint8Array([9, 9, 1, 2, 3, 9])
      const readFile = async (): Promise<Uint8Array> => whole.subarray(2, 5)
      const code = 'return [...(await fs.readFile("tool-results/part", "buffer"))]'
      await expect(run(code, undefined, { readFile })).resolves.toMatchObject({ ok: true, result: "[1,2,3]" })
    })

    it("tells a script that reads an image as text how to read it, on the line of the read", async () => {
      await expect(
        run('\nreturn await fs.readFile("tool-results/logo", "utf8")', undefined, withLogo),
      ).resolves.toEqual({
        ok: false,
        error: {
          kind: "runtime",
          message: 'tool-results/logo is not UTF-8 text: read it without an encoding, or with "base64".',
          line: 2,
        },
        logs: [],
      })
    })

    it.each([
      ["a Uint8Array", "new Uint8Array([1, 2, 255])", [1, 2, 255]],
      ["an ArrayBuffer", "new Uint8Array([1, 2, 255]).buffer", [1, 2, 255]],
      ["a part of a Uint8Array", "new Uint8Array([9, 1, 2, 9]).subarray(1, 3)", [1, 2]],
      ["a DataView", "new DataView(new Uint8Array([9, 1, 2, 9]).buffer, 1, 2)", [1, 2]],
      ["a Uint16Array", "new Uint16Array([258])", [2, 1]],
      ["an empty Uint8Array", "new Uint8Array(0)", []],
      ["an empty ArrayBuffer", "new ArrayBuffer(0)", []],
    ])("writes %s as bytes", async (_label, data, bytes) => {
      const calls: unknown[][] = []
      const code = `await fs.writeFile("scratch/out.bin", ${data})\nreturn (await fs.stat("scratch/out.bin")).size`
      await expect(run(code, undefined, {}, calls)).resolves.toMatchObject({ ok: true, result: String(bytes.length) })
      expect(written(calls.filter(([name]) => name === "writeFile"))).toEqual(bytes)
    })

    it("writes base64 text as the bytes it stands for", async () => {
      const calls: unknown[][] = []
      const code = 'await fs.writeFile("scratch/out.bin", "iVBORw0KGgoA/w==", "base64")'
      await expect(run(code, undefined, {}, calls)).resolves.toMatchObject({ ok: true })
      expect(written(calls)).toEqual([...png])
    })

    it("still writes a string as text, as it is", async () => {
      const calls: unknown[][] = []
      await expect(run('await fs.writeFile("scratch/a.txt", "été")', undefined, {}, calls)).resolves.toMatchObject({
        ok: true,
      })
      expect(calls).toEqual([["writeFile", "scratch/a.txt", "été"]])
    })

    it("gives back every byte that was written, in one script and in the next", async () => {
      const files = fileSystem()
      const sandbox = new QuickJSSandbox({ timeoutMs: 1000 })
      const features = new FeatureSet(new AccessGate(files))
      const write = `
        const every = Uint8Array.from({ length: 256 }, (_, byte) => byte)
        await fs.writeFile("scratch/every.bin", every)
        const back = await fs.readFile("scratch/every.bin", "buffer")
        return back.length === 256 && back.every((byte, index) => byte === index)
      `
      await expect(sandbox.run({ code: write }, features)).resolves.toMatchObject({ ok: true, result: "true" })
      const read = 'return (await fs.readFile("scratch/every.bin", "base64")).length'
      await expect(sandbox.run({ code: read }, features)).resolves.toMatchObject({ ok: true, result: "344" })
      await expect(files.readFile("scratch/every.bin")).resolves.toEqual(Uint8Array.from({ length: 256 }, (_, b) => b))
    })

    it("copies a file that is not text from the results to the write directory", async () => {
      const files = fileSystem()
      await files.writeFile("tool-results/logo", png)
      const code = `
        await fs.writeFile("scratch/logo.png", await fs.readFile("tool-results/logo", "buffer"))
        return await fs.readFile("scratch/logo.png", "base64")
      `
      await expect(
        new QuickJSSandbox({ timeoutMs: 1000 }).run({ code }, new FeatureSet(new AccessGate(files))),
      ).resolves.toMatchObject({
        ok: true,
        result: "iVBORw0KGgoA/w==",
      })
    })

    it("does not write what a script changed after the call", async () => {
      const calls: unknown[][] = []
      const code = `
        const bytes = new Uint8Array([1, 2, 3])
        const writing = fs.writeFile("scratch/out.bin", bytes)
        bytes[0] = 9
        await writing
      `
      await expect(run(code, undefined, {}, calls)).resolves.toMatchObject({ ok: true })
      expect(written(calls)).toEqual([1, 2, 3])
    })

    it("cannot be made to write by a script that replaces what tells bytes apart", async () => {
      const calls: unknown[][] = []
      const code = `
        const bytes = new Uint8Array([1, 2])
        ArrayBuffer.isView = () => false
        Object.defineProperty(ArrayBuffer.prototype, "byteLength", { get: () => -1 })
        globalThis.ArrayBuffer = class {}
        globalThis.Uint8Array = class {}
        await fs.writeFile("scratch/out.bin", bytes)
      `
      await expect(run(code, undefined, {}, calls)).resolves.toMatchObject({ ok: true })
      expect(written(calls)).toEqual([1, 2])
    })

    it("refuses an object that only looks like bytes", async () => {
      const code = 'await fs.writeFile("scratch/out.bin", { buffer: new ArrayBuffer(2), byteOffset: 0, byteLength: 2 })'
      await expect(run(code)).resolves.toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("data must be a string or bytes") },
      })
    })

    it("still has no synchronous calls", async () => {
      const code = 'try { fs.readFileSync("tool-results/logo", "buffer") } catch (error) { return error.message }'
      await expect(run(code)).resolves.toMatchObject({
        ok: true,
        result: "fs.readFileSync is not available: use await fs.readFile instead.",
      })
    })

    it("counts the bytes a script reads against its memory", async () => {
      const readFile = async (): Promise<Uint8Array> => new Uint8Array(40 * MIB)
      const code = 'return (await fs.readFile("tool-results/big", "buffer")).length'
      await expect(run(code, { timeoutMs: 5000, memoryBytes: 16 * MIB }, { readFile })).resolves.toEqual(outOfMemory)
      await expect(run(code, { timeoutMs: 5000, memoryBytes: 128 * MIB }, { readFile })).resolves.toMatchObject({
        ok: true,
        result: String(40 * MIB),
      })
    })
  })

  describe("Buffer", () => {
    it.each([
      ["text from a string", 'Buffer.from("été").toString()', "été"],
      ["the bytes of a string", '[...Buffer.from("été")]', [195, 169, 116, 195, 169]],
      ["text with an emoji and a euro sign", 'Buffer.from("a€😀").toString("utf8")', "a€😀"],
      ["the bytes of an emoji", '[...Buffer.from("😀")]', [240, 159, 152, 128]],
      ["base64 from text", 'Buffer.from("hello").toString("base64")', "aGVsbG8="],
      ["base64 of one byte", 'Buffer.from([255]).toString("base64")', "/w=="],
      ["base64 of two bytes", 'Buffer.from([255, 254]).toString("base64")', "//4="],
      ["no base64 for no bytes", 'Buffer.from([]).toString("base64")', ""],
      ["text from base64", 'Buffer.from("aGVsbG8=", "base64").toString()', "hello"],
      ["text from base64 without padding", 'Buffer.from("aGk", "base64").toString("utf-8")', "hi"],
      ["text from base64 cut by new lines", 'Buffer.from("aGVs\\nbG8=", "base64").toString()', "hello"],
      ["text from URL-safe base64", '[...Buffer.from("_-8", "base64")]', [255, 239]],
      ["bytes from an array", "[...Buffer.from([1, 2, 300])]", [1, 2, 44]],
      ["bytes from an ArrayBuffer", "[...Buffer.from(new Uint8Array([1, 2]).buffer)]", [1, 2]],
      ["bytes from a part of a Uint8Array", "[...Buffer.from(new Uint8Array([9, 1, 2, 9]).subarray(1, 3))]", [1, 2]],
      [
        "one buffer out of several",
        'Buffer.concat([Buffer.from("ab"), Buffer.from("cd"), new Uint8Array([101])]).toString()',
        "abcde",
      ],
      ["an empty buffer out of none", "Buffer.concat([]).length", 0],
      ["a replacement character for bytes that are not text", "Buffer.from([104, 255, 105]).toString()", "h\ufffdi"],
      ["a replacement character for text cut in the middle of a character", "Buffer.from([195]).toString()", "\ufffd"],
      [
        "a replacement character for a character written the long way",
        "Buffer.from([192, 128]).toString().length > 0",
        true,
      ],
      ["a replacement character for half of a pair", 'Buffer.from("\\ud800").toString()', "\ufffd"],
      ["what a part of a buffer holds", 'Buffer.from("hello").subarray(1, 3).toString()', "el"],
      ["true for a buffer", 'Buffer.isBuffer(Buffer.from("a"))', true],
      ["false for a Uint8Array", "Buffer.isBuffer(new Uint8Array(1))", false],
    ])("gives %s", async (_label, expression, expected) => {
      const result = await run(`return ${expression}`)
      expect(result).toMatchObject({ ok: true })
      const value = result.ok ? result.result : undefined
      expect(typeof expected === "string" ? value : JSON.parse(value as string)).toEqual(expected)
    })

    it("turns a large text into bytes and back", async () => {
      const code = `
        const text = "ligne été 😀 — ".repeat(20000)
        const buffer = Buffer.from(text)
        return [buffer.length, buffer.toString() === text, Buffer.from(buffer.toString("base64"), "base64").toString() === text]
      `
      await expect(run(code, { timeoutMs: 10_000 })).resolves.toMatchObject({ ok: true, result: "[420000,true,true]" })
    })

    it.each(['Buffer.from("a").toString("latin1")', 'Buffer.from("a", "hex")'])(
      "refuses an encoding it doesn't have: %s",
      async (expression) => {
        await expect(run(`\nreturn ${expression}`)).resolves.toMatchObject({
          ok: false,
          error: { kind: "runtime", message: expect.stringContaining('Use "utf-8" or "base64".'), line: 2 },
        })
      },
    )

    it("can be written to a file, and comes back as it was", async () => {
      const code = `
        await fs.writeFile("scratch/a.bin", Buffer.from("aGVsbG8=", "base64"))
        return (await fs.readFile("scratch/a.bin")).toString()
      `
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "hello" })
    })

    it("can't be returned as it is: it's bytes", async () => {
      await expect(run('return Buffer.from("a")')).resolves.toMatchObject({
        ok: false,
        error: { message: "Binary data can't be returned: return text or a JSON value." },
      })
    })
  })

  describe("fs.createReadStream", () => {
    const digits = { "scratch/digits.txt": "0123456789" }

    /** Runs a script on a file system that also holds these files, and records the parts that were read. */
    const stream = async (
      code: string,
      extra: Record<string, string | Uint8Array> = digits,
      limits: SandboxLimits = { timeoutMs: 5000 },
    ): Promise<{ result: SandboxResult; ranges: unknown[] }> => {
      const files = fileSystem()
      for (const [path, content] of Object.entries(extra)) {
        await files.writeFile(path, content)
      }
      const ranges: unknown[] = []
      const create = files.createReadStream.bind(files)
      files.createReadStream = (
        path: string,
        options?: { start?: number; end?: number },
      ): AsyncIterable<Uint8Array> => {
        ranges.push([options?.start, options?.end])
        return create(path, options)
      }
      return { result: await new QuickJSSandbox(limits).run({ code }, new FeatureSet(new AccessGate(files))), ranges }
    }
    const collect = (options: string): string => `
      const chunks = []
      for await (const chunk of fs.createReadStream("scratch/digits.txt"${options})) chunks.push(chunk)
    `

    it("reads a file in Buffers with for await, 64 KiB at a time", async () => {
      const big = Uint8Array.from({ length: 150_000 }, (_, index) => index % 251)
      const code = `
        const sizes = []
        let sum = 0
        for await (const chunk of fs.createReadStream("scratch/big.bin")) {
          sizes.push([Buffer.isBuffer(chunk), chunk.length])
          for (const byte of chunk) sum += byte
        }
        return [sizes, sum]
      `
      const { result, ranges } = await stream(code, { "scratch/big.bin": big })
      const sum = big.reduce((total, byte) => total + byte, 0)
      expect(result).toMatchObject({
        ok: true,
        result: JSON.stringify([
          [
            [true, 65_536],
            [true, 65_536],
            [true, 18_928],
          ],
          sum,
        ]),
      })
      expect(ranges).toEqual([
        [0, 65_535],
        [65_536, 131_071],
        [131_072, 196_607],
      ])
    })

    it.each([
      ["", "0123456789"],
      [", { start: 3 }", "3456789"],
      [", { end: 3 }", "0123"],
      [", { start: 2, end: 4 }", "234"],
      [", { start: 0, end: 0 }", "0"],
      [", { start: 9, end: 9 }", "9"],
      [", { start: 5, end: 500 }", "56789"],
      [", { start: 10 }", ""],
      [", { start: 2, end: 7, highWaterMark: 4 }", "234567"],
      [", { highWaterMark: 1 }", "0123456789"],
      [", { highWaterMark: 10 }", "0123456789"],
      [", { highWaterMark: 3, encoding: null }", "0123456789"],
      [', { highWaterMark: 3, encoding: "buffer" }', "0123456789"],
    ])("reads the range given as in Node: createReadStream(path%s)", async (options, expected) => {
      const { result } = await stream(`${collect(options)}\nreturn Buffer.concat(chunks).toString()`)
      expect(result).toMatchObject({ ok: true, result: expected })
    })

    it("asks for a piece at a time, each no bigger than highWaterMark, and never past end", async () => {
      const { result, ranges } = await stream(
        `${collect(", { start: 1, end: 8, highWaterMark: 3 }")}\nreturn chunks.map((chunk) => chunk.toString())`,
      )
      expect(result).toMatchObject({ ok: true, result: '["123","456","78"]' })
      expect(ranges).toEqual([
        [1, 3],
        [4, 6],
        [7, 8],
      ])
    })

    it("stops reading when the script leaves the loop", async () => {
      const code = `
        for await (const chunk of fs.createReadStream("scratch/digits.txt", { highWaterMark: 2 })) {
          if (chunk.toString() === "23") break
        }
        return "left"
      `
      const { result, ranges } = await stream(code)
      expect(result).toMatchObject({ ok: true, result: "left" })
      expect(ranges).toEqual([
        [0, 1],
        [2, 3],
      ])
    })

    it.each([
      ['"utf8"', ["012", "345", "678", "9"]],
      ['{ encoding: "utf-8", highWaterMark: 3 }', ["012", "345", "678", "9"]],
      ['{ encoding: "base64", highWaterMark: 3 }', ["MDEy", "MzQ1", "Njc4", "OQ=="]],
      ['{ encoding: "base64", highWaterMark: 4 }', ["MDEy", "MzQ1", "Njc4OQ=="]],
    ])("gives text when an encoding is given: %s", async (options, chunks) => {
      const given = options.startsWith("{") ? options : `{ encoding: ${options}, highWaterMark: 3 }`
      const { result } = await stream(`${collect(`, ${given}`)}\nreturn chunks`)
      expect(result).toMatchObject({ ok: true, result: JSON.stringify(chunks) })
    })

    it("takes the encoding alone, as Node does", async () => {
      const { result } = await stream(`${collect(', "utf8"')}\nreturn [typeof chunks[0], chunks.join("")]`)
      expect(result).toMatchObject({ ok: true, result: '["string","0123456789"]' })
    })

    it.each([1, 2, 3, 4, 5, 7])("never cuts a character in two, with pieces of %i bytes", async (size) => {
      const text = "aé€😀zé😀€"
      const code = `
        const chunks = []
        for await (const chunk of fs.createReadStream("scratch/text.txt", { encoding: "utf8", highWaterMark: ${size} })) chunks.push(chunk)
        return [chunks.join(""), chunks.every((chunk) => !chunk.includes("\\ufffd") && chunk.length > 0)]
      `
      const { result } = await stream(code, { "scratch/text.txt": text })
      expect(result).toMatchObject({ ok: true, result: JSON.stringify([text, true]) })
    })

    it("gives the same base64 in pieces as in one go", async () => {
      const bytes = Uint8Array.from({ length: 1000 }, (_, index) => (index * 7) % 256)
      const code = `
        let text = ""
        for await (const chunk of fs.createReadStream("scratch/a.bin", { encoding: "base64", highWaterMark: 100 })) text += chunk
        return text
      `
      const { result } = await stream(code, { "scratch/a.bin": bytes })
      expect(result).toMatchObject({ ok: true, result: Buffer.from(bytes).toString("base64") })
    })

    it("lets a script change the encoding with setEncoding", async () => {
      const code = `
        const chunks = []
        for await (const chunk of fs.createReadStream("scratch/digits.txt").setEncoding("utf8")) chunks.push(chunk)
        return chunks
      `
      const { result } = await stream(code)
      expect(result).toMatchObject({ ok: true, result: '["0123456789"]' })
    })

    it("gives nothing for an empty file, as Buffers or as text", async () => {
      const code = `
        const seen = []
        for await (const chunk of fs.createReadStream("scratch/empty")) seen.push(chunk)
        for await (const chunk of fs.createReadStream("scratch/empty", "utf8")) seen.push(chunk)
        return seen.length
      `
      const { result } = await stream(code, { "scratch/empty": "" })
      expect(result).toMatchObject({ ok: true, result: "0" })
    })

    it("counts lines of a file bigger than the script's memory", async () => {
      const line = `${"x".repeat(99)}\n`
      const big = line.repeat(400_000)
      const code = `
        let lines = 0
        for await (const chunk of fs.createReadStream("scratch/big.log", { encoding: "utf8", highWaterMark: 1024 * 1024 })) {
          for (let at = chunk.indexOf("\\n"); at !== -1; at = chunk.indexOf("\\n", at + 1)) lines++
        }
        return lines
      `
      const limits = { timeoutMs: 20_000, memoryBytes: 16 * MIB }
      const { result } = await stream(code, { "scratch/big.log": big }, limits)
      expect(result).toMatchObject({ ok: true, result: "400000" })
      const whole = 'return (await fs.readFile("scratch/big.log", "utf8")).length'
      await expect(stream(whole, { "scratch/big.log": big }, limits)).resolves.toMatchObject({ result: outOfMemory })
    })

    it("works with the events a script knows from Node", async () => {
      const code = `
        const stream = fs.createReadStream("scratch/digits.txt", { encoding: "utf8", highWaterMark: 4 })
        const seen = []
        await new Promise((resolve, reject) => {
          stream.on("data", (chunk) => seen.push(chunk)).on("end", () => seen.push("end")).on("close", resolve).on("error", reject)
        })
        return [stream.path, seen]
      `
      const { result } = await stream(code)
      expect(result).toMatchObject({ ok: true, result: '["scratch/digits.txt",["0123","4567","89","end"]]' })
    })

    it("stops giving data once destroyed", async () => {
      const code = `
        const stream = fs.createReadStream("scratch/digits.txt", { highWaterMark: 2 })
        const seen = []
        for await (const chunk of stream) {
          seen.push(chunk.toString())
          stream.destroy()
        }
        return seen
      `
      const { result } = await stream(code)
      expect(result).toMatchObject({ ok: true, result: '["01"]' })
    })

    it("reports a missing file through the error event", async () => {
      const code = `
        const stream = fs.createReadStream("scratch/nope")
        return await new Promise((resolve) => {
          const seen = []
          stream.on("data", () => seen.push("data"))
          stream.on("end", () => seen.push("end"))
          stream.on("error", (error) => seen.push(error.message))
          stream.on("close", () => resolve(seen))
        })
      `
      const { result } = await stream(code)
      expect(result).toMatchObject({ ok: true, result: '["No such file: scratch/nope."]' })
    })

    it("refuses an event a stream doesn't have", async () => {
      const { result } = await stream('fs.createReadStream("scratch/digits.txt").on("readable", () => {})')
      expect(result).toMatchObject({
        ok: false,
        error: { message: 'A read stream has no "readable" event: use data, end, error or close.', line: 1 },
      })
    })

    it.each([
      ["a missing file", '"scratch/nope"', "No such file: scratch/nope."],
      ["a directory", '"scratch"', "scratch is a directory: use fs.readdir."],
      ["a path outside the directories", '"../etc/passwd"', "No such file or directory: ../etc/passwd."],
      ["a path that is not a string", "42", "fs.createReadStream(path, options?): path must be a string."],
    ])("fails on the line of the loop for %s", async (_label, path, message) => {
      const code = `const stream = fs.createReadStream(${path})\nconst seen = []\nfor await (const chunk of stream) seen.push(chunk)`
      const { result } = await stream(code)
      expect(result).toMatchObject({
        ok: false,
        error: { kind: "runtime", message: expect.stringContaining(message), line: 3 },
      })
    })

    it.each([
      ["{ start: -1 }", 'The value of "start" is out of range. It must be a whole number >= 0. Received -1'],
      ["{ start: 1.5 }", 'The value of "start" is out of range. It must be a whole number >= 0. Received 1.5'],
      ['{ end: "4" }', 'The value of "end" is out of range. It must be a whole number >= 0. Received 4'],
      [
        "{ highWaterMark: 0 }",
        'The value of "highWaterMark" is out of range. It must be a whole number >= 1. Received 0',
      ],
      ["{ start: 5, end: 4 }", 'The value of "start" is out of range. It must be <= "end" (here: 4). Received 5'],
      ['{ encoding: "latin1" }', 'Unknown encoding: "latin1". Use "utf-8" or "base64".'],
      ['"hex"', 'Unknown encoding: "hex". Use "utf-8" or "base64".'],
    ])("refuses the options %s right away, on the line of the call", async (options, message) => {
      const { result, ranges } = await stream(`\nfs.createReadStream("scratch/digits.txt", ${options})`)
      expect(result).toMatchObject({ ok: false, error: { kind: "runtime", message, line: 2 } })
      expect(ranges).toEqual([])
    })

    it("can't write: the results stay read-only and there's no write stream", async () => {
      const { result } = await stream(
        "return [typeof fs.createWriteStream, typeof fs.createReadStreamSync, typeof fs.read]",
      )
      expect(result).toMatchObject({ ok: true, result: '["undefined","undefined","undefined"]' })
    })

    it("is there for require and fs.promises too", async () => {
      const code =
        'return [require("fs").createReadStream === fs.createReadStream, typeof fs.promises.createReadStream]'
      const { result } = await stream(code)
      expect(result).toMatchObject({ ok: true, result: '[true,"function"]' })
    })
  })

  describe("jq", () => {
    it("filters a file outside the script, and gives the script what the filter kept, parsed", async () => {
      const code = `return await jq("/tool-results/invoices.json", '[.[] | select(.status == "open") | .id]')`
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: '["inv_1","inv_3"]' })
    })

    it("reports a filter that fails as a failure the script can catch", async () => {
      await expect(run('return await jq("/tool-results/invoices.json", ".[0] |")')).resolves.toMatchObject({
        ok: false,
        error: { kind: "runtime", message: expect.stringContaining("The jq filter failed.") },
      })
      const code = 'try { await jq("/tool-results/invoices.json", ".[0] |") } catch { return "fallback" }'
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "fallback" })
    })

    it("reports an unknown file without running the filter", async () => {
      await expect(run('return await jq("/tool-results/nope.json", ".")')).resolves.toMatchObject({
        ok: false,
        error: { kind: "runtime", message: expect.stringContaining("No such file: tool-results/nope.json.") },
      })
    })

    it("reports an answer that is not JSON as a failure the script can catch", async () => {
      /** A feature set that answers something that can't be parsed, which the real one never does. */
      class BrokenFeatures extends FeatureSet {
        public override async call(): Promise<string> {
          return "not json"
        }
      }
      const sandbox = new QuickJSSandbox({ timeoutMs: 1000 })
      const features = new BrokenFeatures(new AccessGate(fileSystem()))
      await expect(
        sandbox.run({ code: 'return await jq("/tool-results/x.json", ".")' }, features),
      ).resolves.toMatchObject({
        ok: false,
        error: { kind: "runtime" },
      })
      const code = 'try { await fs.readdir("/scratch") } catch { return "fallback" }'
      await expect(sandbox.run({ code }, features)).resolves.toMatchObject({ ok: true, result: "fallback" })
    })

    it("cannot be fooled by a script that replaces JSON.parse", async () => {
      const code =
        'JSON.parse = () => "hacked"\nJSON.stringify = () => "hacked"\nreturn (await jq("/tool-results/invoices.json", "{kept: length}")).kept'
      await expect(run(code)).resolves.toMatchObject({ ok: true, result: "3" })
    })
  })

  describe("failures", () => {
    it("reports a syntax error without running anything", async () => {
      const result = await run('console.log("ran"); return (')
      expect(result).toMatchObject({ ok: false, error: { kind: "syntax" }, logs: [] })
    })

    it("reports a thrown error", async () => {
      await expect(run('throw new Error("boom")')).resolves.toEqual({
        ok: false,
        error: { kind: "runtime", message: "boom", line: 1 },
        logs: [],
      })
    })

    it("reports a mistake in the script", async () => {
      const result = await run("return missing.length")
      expect(result).toMatchObject({ ok: false, error: { kind: "runtime", message: "'missing' is not defined" } })
    })

    it.each(["setTimeout", "setInterval"])("reports a script that uses %s, which it does not have", async (timer) => {
      await expect(run(`${timer}(() => {}, 10)\nreturn 1`)).resolves.toEqual({
        ok: false,
        error: { kind: "runtime", message: `'${timer}' is not defined`, line: 1 },
        logs: [],
      })
    })

    it("reports a thrown value that is not an error", async () => {
      await expect(run('throw "just a string"')).resolves.toMatchObject({
        ok: false,
        error: { kind: "runtime", message: "just a string" },
      })
    })

    it("reports a script that waits for something that will never happen, instead of waiting with it", async () => {
      await expect(run("await new Promise(() => {})\nreturn 1", {})).resolves.toEqual({
        ok: false,
        error: { kind: "runtime", message: "The script awaits a promise that never settles." },
        logs: [],
      })
    })

    it.each([
      ["a function", "return () => 1"],
      ["a circular object", "const a = {}\na.self = a\nreturn a"],
      ["a BigInt", "return 10n"],
      ["a symbol", 'return Symbol("x")'],
    ])("reports a script that returns %s, which JSON can't hold", async (_label, code) => {
      await expect(run(code)).resolves.toEqual({
        ok: false,
        error: { kind: "not_serializable", message: "The returned value can't be written as JSON." },
        logs: [],
      })
    })

    it.each([
      ["a Uint8Array", "return new Uint8Array([137, 80, 78, 71])"],
      ["an ArrayBuffer", "return new ArrayBuffer(8)"],
      ["a DataView", "return new DataView(new ArrayBuffer(8))"],
      ["a Float64Array", "return new Float64Array(2)"],
    ])("reports a script that returns %s, which is made of bytes", async (_label, code) => {
      await expect(run(code)).resolves.toEqual({
        ok: false,
        error: { kind: "not_serializable", message: "Binary data can't be returned: return text or a JSON value." },
        logs: [],
      })
    })

    it("still returns bytes a script put inside a JSON value, as JSON writes them", async () => {
      await expect(run("return { bytes: [...new Uint8Array([1, 2])] }")).resolves.toMatchObject({
        ok: true,
        result: '{"bytes":[1,2]}',
      })
    })

    it("cannot be fooled about bytes by a script that replaces ArrayBuffer.isView", async () => {
      const code =
        "const bytes = new Uint8Array([1, 2])\nArrayBuffer.isView = () => false\nglobalThis.ArrayBuffer = class {}\nreturn bytes"
      await expect(run(code)).resolves.toMatchObject({ ok: false, error: { kind: "not_serializable" } })
      await expect(run(code)).resolves.toMatchObject({ error: { message: expect.stringContaining("Binary data") } })
    })
  })

  describe("the line of a failure", () => {
    const lineOf = async (code: string): Promise<number | undefined> => {
      const result = await run(code)
      return result.ok ? undefined : result.error.line
    }

    it("counts from the first line of the script", async () => {
      await expect(lineOf("return missing")).resolves.toBe(1)
    })

    it("points at the line that failed", async () => {
      await expect(lineOf("const a = 1\n\nreturn missing.length")).resolves.toBe(3)
    })

    it("points at a syntax error", async () => {
      await expect(lineOf("const a = 1\nconst b = 2\nreturn a +* b\nreturn 4")).resolves.toBe(3)
    })

    it("stays within the script for a syntax error at its very end", async () => {
      await expect(lineOf("const a = 1\nreturn (")).resolves.toBe(2)
    })

    it("points inside the function that failed, not at its caller", async () => {
      await expect(
        lineOf("function first(rows) {\n  return rows[0].id\n}\nconst rows = []\nreturn first(rows)"),
      ).resolves.toBe(2)
    })

    it("points inside a callback", async () => {
      await expect(lineOf("const rows = [{}]\nreturn rows.map((row) =>\n  row.user.name)")).resolves.toBe(3)
    })

    it("still knows the line after the script has waited for data", async () => {
      await expect(
        lineOf(
          'const rows = JSON.parse(await fs.readFile("/tool-results/invoices.json"))\nJSON.parse(await fs.readFile("/tool-results/customers.json"))\nreturn rows.nope()',
        ),
      ).resolves.toBe(3)
    })

    it("points at the read of an unknown file", async () => {
      await expect(
        lineOf('const a = 1\nreturn JSON.parse(await fs.readFile("/tool-results/nope.json"))'),
      ).resolves.toBe(2)
    })

    it("points at the script, not inside the text it gave to JSON.parse", async () => {
      await expect(lineOf('const a = 1\nconst b = 2\nreturn JSON.parse("{")')).resolves.toBe(3)
    })

    it("has no line for a thrown value that is not an error", async () => {
      const result = await run('\nthrow "just a string"')
      expect(result).toEqual({ ok: false, error: { kind: "runtime", message: "just a string" }, logs: [] })
      expect(result.ok || "line" in result.error).toBe(false)
    })

    it("has no line for a thrown object without a stack", async () => {
      await expect(lineOf('\nthrow { message: "homemade" }')).resolves.toBeUndefined()
    })

    it.each([
      ["a timeout", "while (true) {}", { timeoutMs: 20 }],
      ["a result that is not JSON", "return () => 1", { timeoutMs: 1000 }],
    ])("has no line for %s", async (_, code, limits) => {
      const result = await run(code, limits)
      expect(result.ok || "line" in result.error).toBe(false)
    })
  })

  describe("timeout", () => {
    it("stops a script stuck in a synchronous loop", async () => {
      await expect(run("while (true) {}", { timeoutMs: 20 })).resolves.toEqual(timedOut(20))
    })

    it("stops a script stuck in a loop after it waited for data", async () => {
      const code = 'JSON.parse(await fs.readFile("/tool-results/invoices.json"))\nwhile (true) {}'
      await expect(run(code, { timeoutMs: 20 })).resolves.toEqual(timedOut(20))
    })

    it("cannot be held back by a try/catch", async () => {
      const code = 'while (true) { try { while (true) {} } catch { console.log("caught") } }'
      await expect(run(code, { timeoutMs: 20 })).resolves.toEqual(timedOut(20))
    })

    it("stops a script that loops while writing its output", async () => {
      const code = "return { toJSON() { while (true) {} } }"
      await expect(run(code, { timeoutMs: 20 })).resolves.toEqual(timedOut(20))
    })

    it("stops waiting for data that takes too long, and ignores it when it arrives", async () => {
      let arrived = false
      const readFile = async (): Promise<string> => {
        await wait(60)
        arrived = true
        return "[]"
      }
      await expect(
        run('return await fs.readFile("/tool-results/x.json")', { timeoutMs: 20 }, { readFile }),
      ).resolves.toEqual(timedOut(20))
      expect(arrived).toBe(false)
      await wait(80)
      expect(arrived).toBe(true)
    })

    it("gives no time at all to a script with a timeout of 0", async () => {
      await expect(run("return 1", { timeoutMs: 0 })).resolves.toEqual(timedOut(0))
    })

    it("lets a script that finishes in time through", async () => {
      const readFile = async (): Promise<string> => {
        await wait(5)
        return "[1]"
      }
      await expect(
        run('return (JSON.parse(await fs.readFile("/tool-results/x.json"))).length', { timeoutMs: 1000 }, { readFile }),
      ).resolves.toMatchObject({
        ok: true,
        result: "1",
      })
    })

    it("has 30 seconds when no timeout is given", async () => {
      const readFile = async (): Promise<string> => {
        await wait(30)
        return "[1]"
      }
      await expect(
        run('return (JSON.parse(await fs.readFile("/tool-results/x.json"))).length', {}, { readFile }),
      ).resolves.toMatchObject({
        ok: true,
        result: "1",
      })
    })
  })

  describe("memory", () => {
    it("lets go of what a script has read: reading the same file again and again doesn't add up", async () => {
      const readFile = async (): Promise<Uint8Array> => new Uint8Array(4 * MIB)
      const code = `
        let total = 0
        for (let round = 0; round < 20; round++) {
          total += (await fs.readFile("tool-results/big")).length
          total += (await fs.readFile("tool-results/big", "base64")).length > 0 ? 0 : 1
        }
        return total / ${MIB}
      `
      await expect(run(code, { timeoutMs: 10_000, memoryBytes: 32 * MIB }, { readFile })).resolves.toMatchObject({
        ok: true,
        result: "80",
      })
    })

    const limits: SandboxLimits = { timeoutMs: 10000, memoryBytes: 32 * MIB }

    it.each([
      ["long strings", 'const kept = []\nwhile (true) { kept.push("x".repeat(100000) + kept.length) }'],
      ["small objects", "const kept = []\nwhile (true) { kept.push({ index: kept.length }) }"],
      ["one huge allocation", "return new Array(50000000).fill(1).length"],
    ])("stops a script that keeps %s beyond the cap", async (_label, code) => {
      await expect(run(code, limits)).resolves.toEqual(outOfMemory)
    })

    it("cannot be held back by a try/catch", async () => {
      const code = `
        const kept = []
        while (true) {
          try { while (true) { kept.push("x".repeat(100000) + kept.length) } } catch { console.log("caught") }
        }
      `
      const result = await run(code, limits)
      expect(result).toMatchObject({ ok: false, error: { kind: "memory" } })
    })

    it("stops a script whose output does not fit", async () => {
      const code = 'const big = "x".repeat(12000000)\nreturn [big, big, big, big]'
      await expect(run(code, limits)).resolves.toEqual(outOfMemory)
    })

    it("lets a script that stays under the cap through", async () => {
      const code =
        'const kept = []\nfor (let i = 0; i < 100; i++) { kept.push("x".repeat(100000) + i) }\nreturn kept.length'
      await expect(run(code, limits)).resolves.toMatchObject({ ok: true, result: "100" })
    })

    it("rounds a cap below the size of an empty VM up to it", async () => {
      await expect(run("return 1 + 1", { memoryBytes: 1 })).resolves.toMatchObject({ ok: true, result: "2" })
      const code = 'const kept = []\nwhile (true) { kept.push("x".repeat(100000) + kept.length) }'
      await expect(run(code, { memoryBytes: 1 })).resolves.toEqual(outOfMemory)
    })

    it("still has a ceiling when there is no cap", async () => {
      const code = 'const kept = []\nwhile (true) { kept.push("x".repeat(1000000) + kept.length) }'
      await expect(run(code, {})).resolves.toEqual(outOfMemory)
    })

    it("refuses a stored result bigger than the cap, without loading it", async () => {
      const readFile = async (): Promise<string> => JSON.stringify("x".repeat(40 * MIB))
      await expect(
        run('return (JSON.parse(await fs.readFile("/tool-results/x.json"))).length', limits, { readFile }),
      ).resolves.toEqual(outOfMemory)
    })

    it("stops a script when a stored result does not fit next to what it already holds", async () => {
      const readFile = async (): Promise<string> => JSON.stringify("x".repeat(20 * MIB))
      const code =
        'const kept = "y".repeat(20000000) + "z"\nreturn (JSON.parse(await fs.readFile("/tool-results/x.json"))).length + kept.length'
      await expect(run(code, limits, { readFile })).resolves.toEqual(outOfMemory)
    })

    it("stops a script when parsing an answer is what goes over the cap", async () => {
      const readdir = async (): Promise<string[]> => Array.from({ length: 1500000 }, (_, i) => `file-${i}`)
      await expect(run('return (await fs.readdir("/scratch")).length', limits, { readdir })).resolves.toEqual(
        outOfMemory,
      )
    })

    it("gives every run its own memory", async () => {
      const code = 'const kept = "y".repeat(20000000) + "z"\nreturn kept.length'
      const results = await Promise.all([run(code, limits), run(code, limits), run(code, limits)])
      expect(results.map((result) => result.ok)).toEqual([true, true, true])
    })
  })

  describe("logs", () => {
    it("collects what the script prints, in order", async () => {
      const code =
        'console.log("one")\nconsole.info("two")\nconsole.warn("three")\nconsole.error("four")\nconsole.debug("five")\nreturn 1'
      await expect(run(code)).resolves.toEqual({
        ok: true,
        result: "1",
        logs: [
          { level: "log", content: "one" },
          { level: "info", content: "two" },
          { level: "warn", content: "three" },
          { level: "error", content: "four" },
          { level: "debug", content: "five" },
        ],
      })
    })

    it("prints strings as they are and everything else as JSON", async () => {
      const code = 'console.log("count", 3, { a: 1 }, [true], null)\nreturn 1'
      await expect(run(code)).resolves.toMatchObject({
        logs: [{ level: "log", content: 'count 3 {"a":1} [true] null' }],
      })
    })

    it("prints nothing for what JSON can't represent", async () => {
      const code = 'console.log("a", undefined, () => 1, "b")\nreturn 1'
      await expect(run(code)).resolves.toMatchObject({ logs: [{ level: "log", content: "a   b" }] })
    })

    it("keeps the logs printed before a failure", async () => {
      const result = await run('console.log("before")\nthrow new Error("boom")')
      expect(result).toMatchObject({ ok: false, logs: [{ level: "log", content: "before" }] })
    })

    it("keeps separate logs for separate runs", async () => {
      const sandbox = new QuickJSSandbox()
      const features = new FeatureSet(new AccessGate(fileSystem()))
      const first = await sandbox.run({ code: 'console.log("first")\nreturn 1' }, features)
      const second = await sandbox.run({ code: "return 2" }, features)
      expect(first.logs).toEqual([{ level: "log", content: "first" }])
      expect(second.logs).toEqual([])
    })
  })

  describe("what the script can reach", () => {
    it("does not see the sandbox's own variables", async () => {
      const code = "return [typeof input, typeof logs, typeof script, typeof features]"
      await expect(run(code)).resolves.toMatchObject({ result: '["undefined","undefined","undefined","undefined"]' })
    })

    it("is isolated from the host process", async () => {
      const code = "return [typeof process, typeof fetch, typeof setTimeout, typeof globalThis.global]"
      await expect(run(code)).resolves.toMatchObject({
        ok: true,
        result: '["undefined","undefined","undefined","undefined"]',
      })
    })

    it("does not share anything between two runs", async () => {
      await run("globalThis.leaked = 1\nArray.prototype.leaked = 1\nreturn 1")
      await expect(run("return [typeof leaked, typeof [].leaked]")).resolves.toMatchObject({
        result: '["undefined","undefined"]',
      })
    })

    it("cannot reach the host process through the functions it is given", async () => {
      const code = `
        const viaFs = fs.readFile.constructor("return typeof process")()
        const viaJq = jq.constructor("return typeof process")()
        const viaRequire = require.constructor("return typeof process")()
        const viaConsole = console.log.constructor("return typeof process")()
        return [viaFs, viaJq, viaRequire, viaConsole]
      `
      await expect(run(code)).resolves.toMatchObject({
        ok: true,
        result: '["undefined","undefined","undefined","undefined"]',
      })
    })
  })
})

describe("QuickJSSandbox, a script that would take the host down", () => {
  const hostile = 'new Proxy({}, { getPrototypeOf() { throw new Error("boom") } })'
  const notSerializable = {
    ok: false,
    error: { kind: "not_serializable", message: "The returned value can't be written as JSON." },
  }

  it.each([
    ["right away", `return ${hostile}`],
    ["after waiting for an answer", `await fs.readdir("/"); return ${hostile}`],
    [
      "after replacing what tells bytes apart",
      'Object.defineProperty(ArrayBuffer, Symbol.hasInstance, { value() { throw new Error("x") } }); await fs.readdir("/"); return {}',
    ],
  ])("reports a returned value that throws when it's looked at, %s", async (_when, code) => {
    await expect(run(code)).resolves.toMatchObject(notSerializable)
  })

  it.each([
    ["right away", "const f = (n) => f(n + 1) + 1; return f(0)"],
    ["after waiting for an answer", 'await fs.readdir("/"); const f = (n) => f(n + 1) + 1; return f(0)'],
  ])("reports a recursion that never ends as an error of the script, %s", async (_when, code) => {
    await expect(run(code)).resolves.toMatchObject({ ok: false, error: { kind: "runtime", message: "stack overflow" } })
  })

  it("lets the script catch a recursion that never ends", async () => {
    const code = 'const f = () => f(); try { f() } catch (error) { return "caught: " + error.message }'
    await expect(run(code)).resolves.toMatchObject({ ok: true, result: "caught: stack overflow" })
  })

  it.each([
    ["right away", 'return JSON.parse("[".repeat(200000) + "]".repeat(200000)).length'],
    [
      "after waiting for an answer",
      'await fs.readdir("/"); return JSON.parse("[".repeat(200000) + "]".repeat(200000)).length',
    ],
  ])("reports what goes wrong on our side of the VM as a failure of the script, %s", async (_when, code) => {
    await expect(run(code)).resolves.toMatchObject({ ok: false, error: { kind: "runtime" } })
  })

  it("stops keeping what a script prints after 100,000 characters, and says so", async () => {
    const code = 'const line = "x".repeat(30000); for (let i = 0; i < 1000; i++) console.log(line); return "done"'
    const result = await run(code)

    expect(result).toMatchObject({ ok: true, result: "done" })
    expect(result.logs.map((log) => log.content.length)).toEqual([30000, 30000, 30000, 10000, 61])
    expect(result.logs.at(-1)).toEqual({
      level: "warn",
      content: "Logs stop here: a script can print 100000 characters at most.",
    })
  })

  it("answers four calls at a time: the others wait", async () => {
    let reading = 0
    let most = 0
    const readFile = async (): Promise<string> => {
      most = Math.max(most, ++reading)
      await wait(5)
      reading--
      return "[]"
    }
    const code =
      'const all = Array.from({ length: 20 }, () => fs.readFile("tool-results/invoices.json", "utf8")); return (await Promise.all(all)).length'

    await expect(run(code, { timeoutMs: 5000 }, { readFile })).resolves.toMatchObject({ ok: true, result: "20" })
    expect(most).toBe(4)
  })

  it("never makes the calls that were still waiting when the script was stopped", async () => {
    let reads = 0
    const readFile = async (): Promise<string> => {
      reads++
      await wait(100)
      return "[]"
    }
    const code = 'await Promise.all(Array.from({ length: 8 }, () => fs.readFile("tool-results/invoices.json", "utf8")))'

    await expect(run(code, { timeoutMs: 30 }, { readFile })).resolves.toMatchObject({
      ok: false,
      error: { kind: "timeout" },
    })
    await wait(250)
    expect(reads).toBe(4)
  })

  it("stops the jq filters of a script that timed out: the next script has jq right away", async () => {
    const stuck = 'await Promise.all([1, 2, 3, 4].map(() => jq("tool-results/invoices.json", "def loop: loop; loop")))'
    await expect(run(stuck, { timeoutMs: 300 })).resolves.toMatchObject({ ok: false, error: { kind: "timeout" } })

    await expect(run('return await jq("tool-results/invoices.json", "length")')).resolves.toMatchObject({
      ok: true,
      result: "3",
    })
  })
})

describe("QuickJSSandbox, features that were added", () => {
  const base = { answersJson: true, global: true } as const
  const shout: Feature = {
    ...base,
    name: "shout",
    usage: "shout(text)",
    parameters: [{ name: "text", type: "string" }],
    answersJson: false,
    run: async ([text]: unknown[]): Promise<string> => (text as string).toUpperCase(),
  }
  const lookup: Feature = {
    ...base,
    name: "lookup",
    usage: "lookup(id)",
    parameters: [{ name: "id", type: "string" }],
    run: async ([id]: unknown[]): Promise<string> => JSON.stringify({ id, country: "MA" }),
  }

  function runWith(code: string, ...features: Feature[]): Promise<SandboxResult> {
    return new QuickJSSandbox({ timeoutMs: 1000 }).run({ code }, new FeatureSet(new AccessGate(fileSystem()), features))
  }

  it("gives a global feature to the script as a function of its name", async () => {
    await expect(runWith("return [typeof shout, await shout('hello')]", shout)).resolves.toEqual({
      ok: true,
      result: '["function","HELLO"]',
      logs: [],
    })
  })

  it("parses the answer of a feature that answers JSON", async () => {
    await expect(runWith("return (await lookup('cus_2')).country", lookup)).resolves.toMatchObject({ result: "MA" })
  })

  it("gives the script the error of a feature, for it to catch", async () => {
    const result = await runWith("try { await shout(3) } catch (error) { return error.message }", shout)
    expect(result).toMatchObject({ ok: true, result: "shout(text): text must be a string." })
  })

  it("keeps a feature that is not global out of the script's reach", async () => {
    const hidden = { ...shout, global: false }
    await expect(runWith("return typeof shout", hidden)).resolves.toMatchObject({ result: "undefined" })
  })

  it("still has fs and jq next to the added features", async () => {
    const code = "return [await jq('tool-results/invoices.json', 'length'), (await fs.readdir('/')).length]"
    await expect(runWith(code, shout, lookup)).resolves.toMatchObject({ result: "[3,2]" })
  })
})
