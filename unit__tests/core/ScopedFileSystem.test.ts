import { describe, expect, it } from "vitest"
import { FileSystemError } from "../../src/core/FileSystem/FileSystemError.js"
import { InMemoryFileSystem } from "../../src/core/FileSystem/InMemoryFileSystem.js"
import { ScopedFileSystem } from "../../src/core/FileSystem/ScopedFileSystem.js"
import type { FileSystem } from "../../src/core/FileSystem/types.js"
import { readText } from "../fixtures.js"

/** Every piece a stream gives, as one text. */
async function readStream(pieces: AsyncIterable<Uint8Array>): Promise<string> {
  const all: Uint8Array[] = []
  for await (const piece of pieces) {
    all.push(piece)
  }
  return Buffer.concat(all).toString("utf8")
}

describe("ScopedFileSystem", () => {
  it("has the directories of the file system it's built on", () => {
    const scoped = new ScopedFileSystem(new InMemoryFileSystem(), "thread-a")
    expect(scoped).toMatchObject({ resultsDir: "tool-results", writeDir: "scratch" })
  })

  it("has no write directory when the file system underneath has none", async () => {
    const base: FileSystem = Object.assign(new InMemoryFileSystem(), { writeDir: undefined })
    const scoped = new ScopedFileSystem(base, "thread-a")
    expect(scoped.writeDir).toBeUndefined()
    await expect(scoped.writeFile("scratch/a", "x")).rejects.toThrow(new FileSystemError("ENOENT", "scratch/a"))
  })

  it.each(["", ".", "..", "a/b", "a\\b", "a\nb"])("refuses %j as a scope", (scope) => {
    expect(() => new ScopedFileSystem(new InMemoryFileSystem(), scope)).toThrow(
      `Invalid scope: ${JSON.stringify(scope)}. It must be the name of a single directory.`,
    )
  })

  it("keeps its files in a directory of its own inside each directory", async () => {
    const base = new InMemoryFileSystem()
    const scoped = new ScopedFileSystem(base, "thread-a")
    await scoped.writeFile("tool-results/call_1", "[1]")
    await scoped.writeFile("scratch/reports/open.json", "[2]")

    await expect(readText(base, "tool-results/thread-a/call_1")).resolves.toBe("[1]")
    await expect(readText(base, "scratch/thread-a/reports/open.json")).resolves.toBe("[2]")
  })

  it("reads, sizes, streams, lists and deletes what it wrote, under the paths it was given", async () => {
    const scoped = new ScopedFileSystem(new InMemoryFileSystem(), "thread-a")
    await scoped.writeFile("scratch/reports/open.json", "[1,2,3]")

    await expect(readText(scoped, "scratch/reports/open.json")).resolves.toBe("[1,2,3]")
    await expect(scoped.stat("scratch/reports/open.json")).resolves.toEqual({ size: 7 })
    await expect(readStream(scoped.createReadStream("scratch/reports/open.json", { start: 1, end: 3 }))).resolves.toBe(
      "1,2",
    )
    await expect(scoped.readdir("scratch")).resolves.toEqual(["reports"])
    await expect(scoped.readdir("scratch/reports")).resolves.toEqual(["open.json"])
    await scoped.unlink("scratch/reports/open.json")
    await expect(scoped.readdir("scratch")).resolves.toEqual([])
  })

  it("does not see the files of another scope, nor the ones kept outside any scope", async () => {
    const base = new InMemoryFileSystem()
    const a = new ScopedFileSystem(base, "thread-a")
    const b = new ScopedFileSystem(base, "thread-b")
    await base.writeFile("tool-results/call_0", "[0]")
    await a.writeFile("tool-results/call_1", "[1]")
    await b.writeFile("tool-results/call_1", "[2]")

    await expect(readText(a, "tool-results/call_1")).resolves.toBe("[1]")
    await expect(readText(b, "tool-results/call_1")).resolves.toBe("[2]")
    await expect(a.readdir("tool-results")).resolves.toEqual(["call_1"])
    await expect(a.readFile("tool-results/call_0")).rejects.toThrow(
      new FileSystemError("ENOENT", "tool-results/call_0"),
    )
    await expect(a.readFile("tool-results/thread-b/call_1")).rejects.toThrow(
      new FileSystemError("ENOENT", "tool-results/thread-b/call_1"),
    )
  })

  it("has its two directories from the start, empty", async () => {
    const scoped = new ScopedFileSystem(new InMemoryFileSystem(), "thread-a")
    await expect(scoped.readdir("tool-results")).resolves.toEqual([])
    await expect(scoped.readdir("scratch")).resolves.toEqual([])
  })

  it("names the paths it was given in the errors of the file system underneath", async () => {
    const scoped = new ScopedFileSystem(new InMemoryFileSystem(), "thread-a")
    await scoped.writeFile("scratch/a.txt", "x")

    await expect(scoped.readFile("tool-results/nope")).rejects.toThrow(
      new FileSystemError("ENOENT", "tool-results/nope"),
    )
    await expect(scoped.writeFile("scratch/a.txt/b.txt", "x")).rejects.toThrow(
      new FileSystemError("ENOTDIR", "scratch/a.txt"),
    )
    await expect(readStream(scoped.createReadStream("scratch/nope"))).rejects.toThrow(
      new FileSystemError("ENOENT", "scratch/nope"),
    )
    await expect(scoped.readdir("scratch/nope")).rejects.toThrow(new FileSystemError("ENOENT", "scratch/nope"))
  })

  it("refuses a path outside its two directories", async () => {
    const scoped = new ScopedFileSystem(new InMemoryFileSystem(), "thread-a")
    await expect(scoped.readFile("elsewhere/a")).rejects.toThrow(new FileSystemError("ENOENT", "elsewhere/a"))
    await expect(readStream(scoped.createReadStream("elsewhere/a"))).rejects.toThrow(
      new FileSystemError("ENOENT", "elsewhere/a"),
    )
  })

  it("passes on as it is an error that is not about one of its paths", async () => {
    const down = new Error("The store is down.")
    const elsewhere = new FileSystemError("ENOENT", "somewhere/else")
    const base = new InMemoryFileSystem()
    const scoped = new ScopedFileSystem(base, "thread-a")

    base.readFile = (): Promise<Uint8Array> => Promise.reject(down)
    await expect(scoped.readFile("scratch/a")).rejects.toBe(down)
    base.readFile = (): Promise<Uint8Array> => Promise.reject(elsewhere)
    await expect(scoped.readFile("scratch/a")).rejects.toBe(elsewhere)
  })

  it("names its own directory when the file system underneath refuses the one of the scope", async () => {
    const base = new InMemoryFileSystem()
    await base.writeFile("scratch/thread-a", "a file where the scope should be")
    const scoped = new ScopedFileSystem(base, "thread-a")
    await expect(scoped.readdir("scratch")).rejects.toThrow(new FileSystemError("ENOTDIR", "scratch"))
  })
})
