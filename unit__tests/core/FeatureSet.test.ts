import { beforeEach, describe, expect, it } from "vitest"
import type { Feature, FeatureContext } from "../../src/core/Features/Feature.js"
import { FeatureSet } from "../../src/core/Features/FeatureSet.js"
import { AccessGate } from "../../src/core/FileSystem/AccessGate.js"
import { InMemoryFileSystem } from "../../src/core/FileSystem/InMemoryFileSystem.js"
import { readText } from "../fixtures.js"

/** A file system that records every call it receives. */
class SpyFileSystem extends InMemoryFileSystem {
  public readonly calls: string[] = []

  public override async readFile(path: string): Promise<Uint8Array> {
    this.calls.push(`readFile ${path}`)
    return super.readFile(path)
  }
  public override async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    this.calls.push(`writeFile ${path}`)
    await super.writeFile(path, content)
  }
  public override async readdir(path: string): Promise<string[]> {
    this.calls.push(`readdir ${path}`)
    return super.readdir(path)
  }
  public override async stat(path: string): Promise<{ size: number }> {
    this.calls.push(`stat ${path}`)
    return super.stat(path)
  }
  public override async unlink(path: string): Promise<void> {
    this.calls.push(`unlink ${path}`)
    await super.unlink(path)
  }
}

/**
 * The calls of a script, made on a feature set built on the file system it's given.
 */
class ScriptCalls {
  private readonly features: FeatureSet

  public constructor(fileSystem: InMemoryFileSystem) {
    this.features = new FeatureSet(new AccessGate(fileSystem))
  }

  public call(name: string, ...args: unknown[]): Promise<string | Uint8Array | undefined> {
    return this.features.call(name, args, { timeoutMs: 30000 })
  }
}

const FILE_CALLS = ["readFile", "writeFile", "read", "stat", "unlink", "jq"] as const
const ALL_CALLS = [...FILE_CALLS, "readdir"] as const
const LAYOUT = "Files are in tool-results (read-only) and scratch (writable)."

describe("FeatureSet.call", () => {
  let fs: SpyFileSystem
  let script: ScriptCalls

  beforeEach(async () => {
    fs = new SpyFileSystem()
    await fs.writeFile("tool-results/abc", "[1,2,3]")
    await fs.writeFile("scratch/notes.txt", "hello")
    await fs.writeFile("scratch/reports/open.json", '[{"a":1},{"a":2}]')
    fs.calls.length = 0
    script = new ScriptCalls(fs)
  })

  describe("arguments", () => {
    it.each([
      ["readFile", [], "fs.readFile(path, encoding?): path must be a string."],
      ["readFile", [undefined], "fs.readFile(path, encoding?): path must be a string."],
      ["readFile", [1], "fs.readFile(path, encoding?): path must be a string."],
      ["readFile", [{ path: "scratch/notes.txt" }], "fs.readFile(path, encoding?): path must be a string."],
      ["readFile", [new Uint8Array(2)], "fs.readFile(path, encoding?): path must be a string."],
      ["writeFile", [], "fs.writeFile(path, data, encoding?): path must be a string."],
      ["writeFile", [undefined, "text"], "fs.writeFile(path, data, encoding?): path must be a string."],
      ["readdir", [null], "fs.readdir(path): path must be a string."],
      ["stat", [], "fs.stat(path): path must be a string."],
      ["unlink", [true], "fs.unlink(path): path must be a string."],
      ["jq", ["tool-results/abc"], "jq(path, filter): filter must be a string."],
      ["jq", ["tool-results/abc", ["length"]], "jq(path, filter): filter must be a string."],
      ["jq", [undefined, "length"], "jq(path, filter): path must be a string."],
    ] as const)("refuses %s with %j, before the file system sees it", async (name, args, message) => {
      await expect(script.call(name, ...args)).rejects.toThrow(message)
      expect(fs.calls).toEqual([])
    })

    it("ignores what comes after the arguments a call takes", async () => {
      await expect(script.call("readFile", "scratch/notes.txt", "utf8", "more")).resolves.toBe("hello")
      await expect(script.call("stat", "scratch/notes.txt", { bigint: true })).resolves.toBe('{"size":5}')
      await expect(script.call("jq", "tool-results/abc", "length", 3)).resolves.toBe("3")
    })
  })

  describe("encodings", () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255])

    beforeEach(async () => {
      await fs.writeFile("tool-results/logo", png)
      fs.calls.length = 0
    })

    it.each(["utf-8", "utf8", "UTF-8", "Utf8"])("reads a file as text with %j", async (encoding) => {
      await expect(script.call("readFile", "scratch/notes.txt", encoding)).resolves.toBe("hello")
    })

    it.each([[], [undefined], [null], ["buffer"], ["Buffer"]])(
      "reads a file as its bytes with %j, as Node does",
      async (...encoding) => {
        await expect(script.call("readFile", "scratch/notes.txt", ...encoding)).resolves.toEqual(
          new Uint8Array([104, 101, 108, 108, 111]),
        )
        await expect(script.call("readFile", "tool-results/logo", ...encoding)).resolves.toEqual(png)
      },
    )

    it("reads a file as base64 text", async () => {
      await expect(script.call("readFile", "scratch/notes.txt", "base64")).resolves.toBe("aGVsbG8=")
      await expect(script.call("readFile", "tool-results/logo", "BASE64")).resolves.toBe("iVBORw0KGgoA/w==")
    })

    it("reads a file as its bytes", async () => {
      await expect(script.call("readFile", "tool-results/logo", "buffer")).resolves.toEqual(png)
      await expect(script.call("readFile", "scratch/notes.txt", "buffer")).resolves.toEqual(
        new Uint8Array([104, 101, 108, 108, 111]),
      )
    })

    it("encodes only the bytes of the file when the file system answers with a part of a bigger buffer", async () => {
      const whole = new Uint8Array([0, 0, 104, 105, 0, 0])
      fs.readFile = async (): Promise<Uint8Array> => whole.subarray(2, 4)
      await expect(script.call("readFile", "scratch/notes.txt", "base64")).resolves.toBe("aGk=")
      await expect(script.call("readFile", "scratch/notes.txt", "utf8")).resolves.toBe("hi")
    })

    it("says how to read a file that is not text, where text was asked for", async () => {
      const notText = 'tool-results/logo is not UTF-8 text: read it without an encoding, or with "base64".'
      await expect(script.call("readFile", "tool-results/logo", "utf8")).rejects.toThrow(notText)
      await expect(script.call("jq", "tool-results/logo", "length")).rejects.toThrow(notText)
    })

    it.each([
      ["latin1", '"latin1"'],
      ["hex", '"hex"'],
      ["", '""'],
      [5, "5"],
      [{ encoding: "utf8" }, '{"encoding":"utf8"}'],
      [new Uint8Array(1), '{"0":0}'],
    ])("refuses the encoding %j, before the file system sees it", async (encoding, shown) => {
      const unknown = `Unknown encoding: ${shown}. Use "utf-8", "base64" or "buffer".`
      await expect(script.call("readFile", "scratch/notes.txt", encoding)).rejects.toThrow(unknown)
      await expect(script.call("writeFile", "scratch/a.txt", "text", encoding)).rejects.toThrow(unknown)
      expect(fs.calls).toEqual([])
    })

    it("checks the path before the encoding", async () => {
      await expect(script.call("readFile", "../etc/passwd", "latin1")).rejects.toThrow("No such file or directory")
      await expect(script.call("writeFile", "tool-results/a", "x", "latin1")).rejects.toThrow("read-only")
    })

    it("writes bytes as they are, whatever the encoding", async () => {
      await script.call("writeFile", "scratch/logo", png)
      await script.call("writeFile", "scratch/logo2", png, "utf-8")
      await script.call("writeFile", "scratch/logo3", png, "base64")
      for (const path of ["scratch/logo", "scratch/logo2", "scratch/logo3"]) {
        await expect(fs.readFile(path)).resolves.toEqual(png)
      }
      await expect(script.call("stat", "scratch/logo")).resolves.toBe('{"size":10}')
    })

    it("writes an empty file from no bytes, or from an empty string", async () => {
      await script.call("writeFile", "scratch/empty", new Uint8Array(0))
      await script.call("writeFile", "scratch/empty.txt", "")
      await script.call("writeFile", "scratch/empty.b64", "", "base64")
      for (const path of ["scratch/empty", "scratch/empty.txt", "scratch/empty.b64"]) {
        await expect(script.call("stat", path)).resolves.toBe('{"size":0}')
      }
    })

    it("writes a string as text by default, and decodes it when it's base64", async () => {
      await script.call("writeFile", "scratch/a.txt", "aGk=")
      await script.call("writeFile", "scratch/b.txt", "aGk=", "base64")
      await script.call("writeFile", "scratch/c.txt", "aGk", "base64")
      await expect(script.call("readFile", "scratch/a.txt", "utf8")).resolves.toBe("aGk=")
      await expect(script.call("readFile", "scratch/b.txt", "utf8")).resolves.toBe("hi")
      await expect(script.call("readFile", "scratch/c.txt", "utf8")).resolves.toBe("hi")
    })

    it("gives back, through base64, the bytes that were written through base64", async () => {
      const every = Uint8Array.from({ length: 256 }, (_, byte) => byte)
      const base64 = Buffer.from(every).toString("base64")
      await script.call("writeFile", "scratch/every", base64, "base64")
      await expect(script.call("readFile", "scratch/every", "base64")).resolves.toBe(base64)
      await expect(script.call("readFile", "scratch/every", "buffer")).resolves.toEqual(every)
    })

    it.each(["not base64!", "aGk=\n", "aGk===", "a-b_"])("refuses %j as base64, and writes nothing", async (data) => {
      await expect(script.call("writeFile", "scratch/a.txt", data, "base64")).rejects.toThrow(
        "fs.writeFile(path, data, encoding?): data is not valid base64.",
      )
      expect(fs.calls).toEqual([])
    })

    it("refuses a string given as a buffer", async () => {
      await expect(script.call("writeFile", "scratch/a.txt", "hi", "buffer")).rejects.toThrow(
        'fs.writeFile(path, data, encoding?): "buffer" is for bytes. For a string, use "utf-8" or "base64".',
      )
      expect(fs.calls).toEqual([])
    })

    it.each([[undefined], [null], [5], [{ a: 1 }], [[1, 2]]])(
      "refuses %j as data, and writes nothing",
      async (data) => {
        await expect(script.call("writeFile", "scratch/a.txt", data)).rejects.toThrow(
          "fs.writeFile(path, data, encoding?): data must be a string or bytes (a Uint8Array or an ArrayBuffer).",
        )
        await expect(script.call("writeFile", "scratch/a.txt")).rejects.toThrow("data must be a string or bytes")
        expect(fs.calls).toEqual([])
      },
    )
  })

  describe("a part of a file", () => {
    beforeEach(async () => {
      await fs.writeFile("scratch/digits.txt", "0123456789")
    })
    const read = async (...args: unknown[]): Promise<string> =>
      new TextDecoder().decode((await script.call("read", ...args)) as Uint8Array)

    it.each([
      [0, 9, "0123456789"],
      [0, 0, "0"],
      [2, 4, "234"],
      [9, 9, "9"],
      [5, 500, "56789"],
      [10, 20, ""],
      [500, 600, ""],
    ])("reads from byte %i to byte %i, both included", async (start, end, text) => {
      await expect(read("scratch/digits.txt", start, end)).resolves.toBe(text)
    })

    it("answers with bytes, in one piece, however many the file system gives", async () => {
      const big = Uint8Array.from({ length: 200_000 }, (_, index) => index % 251)
      await fs.writeFile("scratch/big.bin", big)
      const part = (await script.call("read", "scratch/big.bin", 10, 150_009)) as Uint8Array
      expect(part).toBeInstanceOf(Uint8Array)
      expect(part.byteLength).toBe(150_000)
      expect(new Uint8Array(part)).toEqual(big.subarray(10, 150_010))
    })

    it("asks the file system for that part only, under a clean path", async () => {
      const asked: unknown[] = []
      const stream = fs.createReadStream.bind(fs)
      fs.createReadStream = (path: string, options?: { start?: number; end?: number }): ReturnType<typeof stream> => {
        asked.push([path, options])
        return stream(path, options)
      }
      await read("/scratch/./digits.txt", 2, 4)
      expect(asked).toEqual([["scratch/digits.txt", { start: 2, end: 4 }]])
    })

    it.each([
      [[], "start and end must be whole numbers from 0, with start <= end."],
      [[0], "start and end must be whole numbers from 0, with start <= end."],
      [[-1, 4], "start and end must be whole numbers from 0, with start <= end."],
      [[1.5, 4], "start and end must be whole numbers from 0, with start <= end."],
      [[0, Number.POSITIVE_INFINITY], "start and end must be whole numbers from 0, with start <= end."],
      [[0, Number.NaN], "start and end must be whole numbers from 0, with start <= end."],
      [["0", "4"], "start and end must be whole numbers from 0, with start <= end."],
      [[5, 4], "start and end must be whole numbers from 0, with start <= end."],
    ])("refuses the positions %j", async (positions, message) => {
      await expect(script.call("read", "scratch/digits.txt", ...positions)).rejects.toThrow(
        `fs.createReadStream(path, options?): ${message}`,
      )
    })

    it("follows the same rules as readFile for the path", async () => {
      await expect(script.call("read", 5, 0, 1)).rejects.toThrow(
        "fs.createReadStream(path, options?): path must be a string.",
      )
      await expect(script.call("read", "../etc/passwd", 0, 1)).rejects.toThrow("No such file or directory")
      await expect(script.call("read", "/", 0, 1)).rejects.toThrow("/ is a directory: use fs.readdir.")
      await expect(script.call("read", "scratch/nope", 0, 1)).rejects.toThrow("No such file: scratch/nope.")
      await expect(script.call("read", "scratch", 0, 1)).rejects.toThrow("scratch is a directory: use fs.readdir.")
      await expect(read("tool-results/abc", 0, 2)).resolves.toBe("[1,")
    })
  })

  describe("paths outside the directories", () => {
    it.each([
      "/etc/passwd",
      "../secret.txt",
      "..",
      "tool-results/../../etc/passwd",
      "scratch/../../etc/passwd",
      "scratch/reports/../../../etc/passwd",
      "/../etc/passwd",
      "tool-results-other/a.json",
      "scratchpad",
      "relative.txt",
    ])("refuses %j for every call, before the file system sees it", async (path) => {
      for (const name of ALL_CALLS) {
        await expect(script.call(name, path, "x")).rejects.toThrow(`No such file or directory: ${path}. ${LAYOUT}`)
      }
      expect(fs.calls).toEqual([])
    })

    it.each([
      ["a backslash", "scratch\\notes.txt"],
      ["a backslash used to climb out", "scratch/..\\..\\secret.txt"],
      ["a null byte", "scratch/notes.txt\u0000.json"],
      ["a new line", "scratch/a\nb"],
      ["a tab", "scratch/a\tb"],
      ["a delete character", "scratch/a\u007fb"],
    ])("refuses %s for every call, before the file system sees it", async (_label, path) => {
      for (const name of ALL_CALLS) {
        await expect(script.call(name, path, "x")).rejects.toThrow(
          `Invalid path: ${JSON.stringify(path)}. A path can't hold a backslash or a control character.`,
        )
      }
      expect(fs.calls).toEqual([])
    })
  })

  describe("paths inside the directories", () => {
    it.each([
      "scratch/notes.txt",
      "/scratch/notes.txt",
      "//scratch//notes.txt",
      "./scratch/notes.txt",
      "scratch/./notes.txt",
      "scratch/reports/../notes.txt",
      "tool-results/../scratch/notes.txt",
      "/../scratch/notes.txt",
    ])("cleans %j up before giving it to the file system", async (path) => {
      await expect(script.call("readFile", path, "utf8")).resolves.toBe("hello")
      expect(fs.calls).toEqual(["readFile scratch/notes.txt"])
    })

    it("accepts spaces, accents and punctuation in a name", async () => {
      const path = "scratch/my notes (été) *?:%.txt"
      await script.call("writeFile", path, "1")
      await expect(script.call("readFile", path, "utf8")).resolves.toBe("1")
      expect(fs.calls).toEqual([`writeFile ${path}`, `readFile ${path}`])
    })

    it("reaches files in subfolders", async () => {
      await script.call("writeFile", "scratch/reports/2026/q1.json", "[]")
      await expect(script.call("readFile", "/scratch/reports/2026/q1.json", "utf8")).resolves.toBe("[]")
      await expect(script.call("stat", "scratch/reports/open.json")).resolves.toBe('{"size":17}')
    })
  })

  describe("the results directory", () => {
    it("can be read", async () => {
      await expect(script.call("readFile", "tool-results/abc", "utf8")).resolves.toBe("[1,2,3]")
      await expect(script.call("stat", "tool-results/abc")).resolves.toBe('{"size":7}')
      await expect(script.call("jq", "tool-results/abc", "length")).resolves.toBe("3")
    })

    it.each([
      "tool-results/abc",
      "/tool-results/new.json",
      "tool-results/sub/new.json",
      "tool-results",
      "scratch/../tool-results/abc",
    ])("can't be written to or deleted from, through %j", async (path) => {
      const readOnly = "tool-results is read-only: use scratch instead."
      await expect(script.call("writeFile", path, "[]")).rejects.toThrow(readOnly)
      await expect(script.call("unlink", path)).rejects.toThrow(readOnly)
      expect(fs.calls).toEqual([])
      await expect(readText(fs, "tool-results/abc")).resolves.toBe("[1,2,3]")
    })
  })

  describe("the write directory", () => {
    it("can be written to, read and deleted from", async () => {
      await expect(script.call("writeFile", "/scratch/a.txt", "été")).resolves.toBeUndefined()
      await expect(script.call("readFile", "scratch/a.txt", "utf8")).resolves.toBe("été")
      await expect(script.call("stat", "scratch/a.txt")).resolves.toBe('{"size":5}')
      await expect(script.call("unlink", "scratch/a.txt")).resolves.toBeUndefined()
      await expect(script.call("readFile", "scratch/a.txt")).rejects.toThrow("No such file: scratch/a.txt.")
    })
  })

  describe("a file system with no write directory", () => {
    beforeEach(() => {
      Object.defineProperty(fs, "writeDir", { value: undefined })
    })

    it("is read-only everywhere", async () => {
      const readOnly = "Files are read-only: a script can't write or delete."
      await expect(script.call("writeFile", "tool-results/abc", "x")).rejects.toThrow(readOnly)
      await expect(script.call("unlink", "tool-results/abc")).rejects.toThrow(readOnly)
      await expect(script.call("readFile", "tool-results/abc", "utf8")).resolves.toBe("[1,2,3]")
      expect(fs.calls).toEqual(["readFile tool-results/abc"])
    })

    it("doesn't reach what was the write directory", async () => {
      const outside = "No such file or directory: scratch/notes.txt. Files are in tool-results (read-only)."
      await expect(script.call("readFile", "scratch/notes.txt")).rejects.toThrow(outside)
      await expect(script.call("writeFile", "scratch/notes.txt", "x")).rejects.toThrow(outside)
      await expect(script.call("readdir", "scratch")).rejects.toThrow("No such file or directory: scratch.")
      await expect(script.call("readdir", "/")).resolves.toBe('["tool-results"]')
      expect(fs.calls).toEqual([])
    })
  })

  describe("the root", () => {
    it.each(["/", "", ".", "./", "scratch/.."])(
      "lists the directories for %j, without asking the file system",
      async (path) => {
        await expect(script.call("readdir", path)).resolves.toBe('["tool-results","scratch"]')
        expect(fs.calls).toEqual([])
      },
    )

    it("is not a file", async () => {
      for (const name of FILE_CALLS) {
        await expect(script.call(name, "/", "x")).rejects.toThrow("/ is a directory: use fs.readdir.")
      }
      expect(fs.calls).toEqual([])
    })
  })

  describe("readdir", () => {
    it("lists what a directory holds, sorted, whatever slashes surround it", async () => {
      await script.call("writeFile", "scratch/b.txt", "")
      await script.call("writeFile", "scratch/a.txt", "")
      for (const path of ["scratch", "/scratch", "/scratch/", "scratch/"]) {
        await expect(script.call("readdir", path)).resolves.toBe('["a.txt","b.txt","notes.txt","reports"]')
      }
      await expect(script.call("readdir", "tool-results")).resolves.toBe('["abc"]')
    })

    it("lists a subfolder", async () => {
      await expect(script.call("readdir", "/scratch/reports/")).resolves.toBe('["open.json"]')
      expect(fs.calls).toEqual(["readdir scratch/reports"])
    })
  })

  describe("jq", () => {
    it("filters a file of either directory", async () => {
      await expect(script.call("jq", "/scratch/reports/open.json", "map(.a) | add")).resolves.toBe("3")
      await expect(script.call("jq", "tool-results/abc", "add")).resolves.toBe("6")
    })

    it("reports a missing file like readFile does, without starting jq", async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        await expect(script.call("jq", "tool-results/gone", ".")).rejects.toThrow(
          "No such file: tool-results/gone. It may have expired: call the original tool again.",
        )
      }
      await expect(script.call("jq", "tool-results/abc", "length")).resolves.toBe("3")
    })
  })

  describe("what the file system refuses", () => {
    it("goes to the script as the file system said it", async () => {
      await expect(script.call("readFile", "scratch/nope")).rejects.toThrow(/^No such file: scratch\/nope\.$/)
      await expect(script.call("stat", "tool-results/gone")).rejects.toThrow("It may have expired")
      await expect(script.call("unlink", "scratch/nope")).rejects.toThrow("No such file: scratch/nope.")
      await expect(script.call("readFile", "/scratch/reports/")).rejects.toThrow(
        "scratch/reports is a directory: use fs.readdir.",
      )
      await expect(script.call("jq", "scratch", ".")).rejects.toThrow("scratch is a directory: use fs.readdir.")
      await expect(script.call("readdir", "scratch/notes.txt")).rejects.toThrow(
        "scratch/notes.txt is a file: use fs.readFile.",
      )
      await expect(script.call("readdir", "scratch/nope")).rejects.toThrow("No such directory: scratch/nope.")
      await expect(script.call("writeFile", "scratch", "x")).rejects.toThrow("scratch is a directory")
      await expect(script.call("writeFile", "scratch/notes.txt/a", "x")).rejects.toThrow("scratch/notes.txt is a file")
    })

    it("goes to the script whatever the file system is", async () => {
      fs.readFile = async (): Promise<Uint8Array> => {
        throw new Error("ENOENT: no such file or directory, open 'scratch/a.txt'")
      }
      await expect(script.call("readFile", "scratch/a.txt")).rejects.toThrow("ENOENT: no such file or directory")
    })
  })
})

describe("FeatureSet, its list", () => {
  /** A feature of our own: the number of lines of a file. */
  const countLines: Feature = {
    name: "countLines",
    usage: "countLines(path)",
    parameters: [{ name: "path", type: "string" }],
    answersJson: true,
    global: true,
    doc: "`await countLines(path)` gives the number of lines of a file.",
    run: async ([path]: unknown[], { files }: FeatureContext): Promise<string> =>
      String((await files.readText(path as string)).split("\n").length),
  }

  async function featureSet(...features: Feature[]): Promise<FeatureSet> {
    const fileSystem = new InMemoryFileSystem()
    await fileSystem.writeFile("tool-results/abc", "one\ntwo\nthree")
    return new FeatureSet(new AccessGate(fileSystem), features)
  }

  it("has the calls on files and jq when none is added", async () => {
    const names = (await featureSet()).list.map((feature) => feature.name)
    expect(names).toEqual(["readFile", "writeFile", "read", "readdir", "stat", "unlink", "jq"])
  })

  it("answers the calls of a feature that was added, after the built-in ones", async () => {
    const withLines = await featureSet(countLines)
    expect(withLines.list.map((feature) => feature.name).slice(-2)).toEqual(["jq", "countLines"])
    await expect(withLines.call("countLines", ["tool-results/abc"])).resolves.toBe("3")
    await expect(withLines.call("readFile", ["tool-results/abc", "utf8"])).resolves.toBe("one\ntwo\nthree")
  })

  it("checks the arguments of an added feature as it does for its own", async () => {
    const withLines = await featureSet(countLines)
    await expect(withLines.call("countLines", [3])).rejects.toThrow("countLines(path): path must be a string.")
  })

  it("holds an added feature to the rules on paths", async () => {
    const withLines = await featureSet(countLines)
    await expect(withLines.call("countLines", ["../etc/passwd"])).rejects.toThrow("No such file or directory")
    await expect(withLines.call("countLines", ["tool-results/gone"])).rejects.toThrow(
      "No such file: tool-results/gone. It may have expired: call the original tool again.",
    )
  })

  it("lets a feature take the place of a built-in one, where it was", async () => {
    const noJq: Feature = {
      ...countLines,
      name: "jq",
      run: (): Promise<string> => Promise.reject(new Error("jq is off here.")),
    }
    const withoutJq = await featureSet(noJq)
    expect(withoutJq.list).toHaveLength(7)
    expect(withoutJq.list[6]).toBe(noJq)
    await expect(withoutJq.call("jq", ["tool-results/abc", "length"])).rejects.toThrow("jq is off here.")
  })

  it("refuses a call it has no feature for", async () => {
    await expect((await featureSet()).call("exec", ["ls"])).rejects.toThrow("A script has no exec call.")
  })

  it("tells a feature where the files are", async () => {
    const { files } = await featureSet()
    expect([files.resultsDir, files.writeDir]).toEqual(["tool-results", "scratch"])
  })
})
