import { beforeEach, describe, expect, it } from "vitest"
import { FileSystemError } from "../../src/core/FileSystem/FileSystemError.js"
import { InMemoryFileSystem } from "../../src/core/FileSystem/InMemoryFileSystem.js"
import { readText } from "../fixtures.js"

describe("InMemoryFileSystem", () => {
  let files: InMemoryFileSystem

  beforeEach(() => {
    files = new InMemoryFileSystem()
  })

  it("names its two directories", () => {
    expect(files.resultsDir).toBe("tool-results")
    expect(files.writeDir).toBe("scratch")
  })

  describe("files", () => {
    it("returns what was written", async () => {
      await files.writeFile("scratch/a.txt", "value")
      await expect(readText(files, "scratch/a.txt")).resolves.toBe("value")
    })

    it("keeps files separate", async () => {
      await files.writeFile("scratch/a.txt", "1")
      await files.writeFile("scratch/b.txt", "2")
      await expect(readText(files, "scratch/a.txt")).resolves.toBe("1")
      await expect(readText(files, "scratch/b.txt")).resolves.toBe("2")
    })

    it("replaces a file that is written again", async () => {
      await files.writeFile("scratch/a.txt", "old")
      await files.writeFile("scratch/a.txt", "new")
      await expect(readText(files, "scratch/a.txt")).resolves.toBe("new")
    })

    it("keeps an empty file as a real file", async () => {
      await files.writeFile("scratch/a.txt", "")
      await expect(readText(files, "scratch/a.txt")).resolves.toBe("")
      await expect(files.stat("scratch/a.txt")).resolves.toEqual({ size: 0 })
    })

    it("gives the size of a file in bytes", async () => {
      await files.writeFile("scratch/a.txt", "été")
      await expect(files.stat("scratch/a.txt")).resolves.toEqual({ size: 5 })
    })

    it("deletes a file", async () => {
      await files.writeFile("scratch/a.txt", "value")
      await files.unlink("scratch/a.txt")
      await expect(files.readFile("scratch/a.txt")).rejects.toThrow("ENOENT: no such file or directory, scratch/a.txt")
    })

    it("accepts any character in a name", async () => {
      await files.writeFile("scratch/my notes (été) *.txt", "1")
      await expect(readText(files, "scratch/my notes (été) *.txt")).resolves.toBe("1")
      await expect(files.readdir("scratch")).resolves.toEqual(["my notes (été) *.txt"])
    })

    it("does not share files between instances", async () => {
      await files.writeFile("scratch/a.txt", "value")
      await expect(new InMemoryFileSystem().readFile("scratch/a.txt")).rejects.toThrow("ENOENT")
    })
  })

  describe("a file that is not there", () => {
    it.each(["readFile", "stat", "unlink"] as const)("is an error for %s", async (call) => {
      await expect(files[call]("scratch/missing.txt")).rejects.toThrow(
        new FileSystemError("ENOENT", "scratch/missing.txt"),
      )
    })

    it("comes with a way to recover when it is a result", async () => {
      await expect(files.readFile("tool-results/gone")).rejects.toThrow(
        new FileSystemError("ENOENT", "tool-results/gone"),
      )
    })
  })

  describe("subfolders", () => {
    beforeEach(async () => {
      await files.writeFile("scratch/a.txt", "1")
      await files.writeFile("scratch/reports/open.json", "2")
      await files.writeFile("scratch/reports/closed.json", "3")
      await files.writeFile("scratch/reports/2026/q1.json", "4")
      await files.writeFile("tool-results/call_1", "5")
    })

    it("exist as soon as a file is written in them", async () => {
      await expect(readText(files, "scratch/reports/2026/q1.json")).resolves.toBe("4")
    })

    it("lists what a directory holds directly, files and directories, each once", async () => {
      expect((await files.readdir("scratch")).sort()).toEqual(["a.txt", "reports"])
      expect((await files.readdir("scratch/reports")).sort()).toEqual(["2026", "closed.json", "open.json"])
      await expect(files.readdir("scratch/reports/2026")).resolves.toEqual(["q1.json"])
      await expect(files.readdir("tool-results")).resolves.toEqual(["call_1"])
    })

    it("does not mix up directories whose names start the same", async () => {
      await files.writeFile("scratch/reports-old/x.json", "6")
      expect((await files.readdir("scratch/reports")).sort()).toEqual(["2026", "closed.json", "open.json"])
    })

    it("are gone once their last file is deleted", async () => {
      await files.unlink("scratch/reports/2026/q1.json")
      await expect(files.readdir("scratch/reports/2026")).rejects.toThrow(
        new FileSystemError("ENOENT", "scratch/reports/2026"),
      )
      expect((await files.readdir("scratch/reports")).sort()).toEqual(["closed.json", "open.json"])
    })
  })

  describe("the two top directories", () => {
    it("always exist, even empty", async () => {
      await expect(files.readdir("tool-results")).resolves.toEqual([])
      await expect(files.readdir("scratch")).resolves.toEqual([])
    })
  })

  describe("a call used on the wrong thing", () => {
    beforeEach(async () => {
      await files.writeFile("scratch/a.txt", "1")
      await files.writeFile("scratch/reports/open.json", "2")
    })

    it.each(["readFile", "stat", "unlink"] as const)("refuses %s on a directory", async (call) => {
      await expect(files[call]("scratch/reports")).rejects.toThrow(new FileSystemError("EISDIR", "scratch/reports"))
      await expect(files[call]("scratch")).rejects.toThrow(new FileSystemError("EISDIR", "scratch"))
    })

    it("refuses readdir on a file", async () => {
      await expect(files.readdir("scratch/a.txt")).rejects.toThrow(new FileSystemError("ENOTDIR", "scratch/a.txt"))
    })

    it("refuses readdir on a directory that is not there", async () => {
      await expect(files.readdir("scratch/nope")).rejects.toThrow(new FileSystemError("ENOENT", "scratch/nope"))
    })

    it("refuses to write a file where a directory is", async () => {
      await expect(files.writeFile("scratch/reports", "x")).rejects.toThrow(
        new FileSystemError("EISDIR", "scratch/reports"),
      )
      await expect(files.writeFile("scratch", "x")).rejects.toThrow(new FileSystemError("EISDIR", "scratch"))
      await expect(files.readdir("scratch/reports")).resolves.toEqual(["open.json"])
    })

    it("refuses to write a file under a file", async () => {
      await expect(files.writeFile("scratch/a.txt/b.txt", "x")).rejects.toThrow(
        new FileSystemError("ENOTDIR", "scratch/a.txt"),
      )
      await expect(files.writeFile("scratch/a.txt/deep/b.txt", "x")).rejects.toThrow(
        new FileSystemError("ENOTDIR", "scratch/a.txt"),
      )
      await expect(readText(files, "scratch/a.txt")).resolves.toBe("1")
    })
  })

  describe("bytes", () => {
    const png = new Uint8Array([137, 80, 78, 71, 0, 255])

    it("gives back the bytes that were written, as they were", async () => {
      await files.writeFile("tool-results/logo", png)
      await expect(files.readFile("tool-results/logo")).resolves.toEqual(png)
      await expect(files.stat("tool-results/logo")).resolves.toEqual({ size: 6 })
    })

    it("gives back text as its UTF-8 bytes", async () => {
      await files.writeFile("scratch/a.txt", "été")
      await expect(files.readFile("scratch/a.txt")).resolves.toEqual(new Uint8Array([195, 169, 116, 195, 169]))
      await expect(files.stat("scratch/a.txt")).resolves.toEqual({ size: 5 })
    })

    it("always answers with a Uint8Array, for text and for bytes", async () => {
      await files.writeFile("scratch/a.txt", "text")
      await files.writeFile("scratch/b.bin", Buffer.from([1, 2]))
      expect(await files.readFile("scratch/a.txt")).toBeInstanceOf(Uint8Array)
      expect(await files.readFile("scratch/b.bin")).toBeInstanceOf(Uint8Array)
    })

    it("keeps its own copy: changing the buffer afterwards doesn't change the file", async () => {
      const buffer = new Uint8Array([1, 2, 3])
      await files.writeFile("scratch/a.bin", buffer)
      buffer[0] = 9
      await expect(files.readFile("scratch/a.bin")).resolves.toEqual(new Uint8Array([1, 2, 3]))
    })

    it("keeps its own copy of a Node Buffer too", async () => {
      const buffer = Buffer.from([1, 2, 3])
      await files.writeFile("scratch/a.bin", buffer)
      buffer[0] = 9
      await expect(files.readFile("scratch/a.bin")).resolves.toEqual(new Uint8Array([1, 2, 3]))
    })

    it("keeps only the part of a buffer it was given", async () => {
      const whole = new Uint8Array([0, 0, 7, 8, 0])
      await files.writeFile("scratch/a.bin", whole.subarray(2, 4))
      await expect(files.readFile("scratch/a.bin")).resolves.toEqual(new Uint8Array([7, 8]))
      await expect(files.stat("scratch/a.bin")).resolves.toEqual({ size: 2 })
    })

    it("keeps an empty file of bytes as a real file", async () => {
      await files.writeFile("scratch/empty", new Uint8Array(0))
      await expect(files.readFile("scratch/empty")).resolves.toEqual(new Uint8Array(0))
      await expect(files.readdir("scratch")).resolves.toEqual(["empty"])
    })

    describe("in pieces", () => {
      const collect = async (stream: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> => {
        const pieces: Uint8Array[] = []
        for await (const piece of stream) {
          pieces.push(piece)
        }
        return pieces
      }
      const text = async (stream: AsyncIterable<Uint8Array>): Promise<string> =>
        new TextDecoder().decode(Buffer.concat(await collect(stream)))

      beforeEach(async () => {
        await files.writeFile("scratch/digits.txt", "0123456789")
      })

      it("gives the whole file when no range is given", async () => {
        await expect(text(files.createReadStream("scratch/digits.txt"))).resolves.toBe("0123456789")
        await expect(text(files.createReadStream("scratch/digits.txt", {}))).resolves.toBe("0123456789")
      })

      it.each([
        [{ start: 3 }, "3456789"],
        [{ end: 3 }, "0123"],
        [{ start: 2, end: 4 }, "234"],
        [{ start: 0, end: 0 }, "0"],
        [{ start: 9, end: 9 }, "9"],
        [{ start: 5, end: 500 }, "56789"],
        [{ start: 10 }, ""],
        [{ start: 500, end: 600 }, ""],
      ])("reads the range %j, end included, as Node does", async (range, expected) => {
        await expect(text(files.createReadStream("scratch/digits.txt", range))).resolves.toBe(expected)
      })

      it("gives a large file in pieces of 64 KiB", async () => {
        const big = Uint8Array.from({ length: 150_000 }, (_, index) => index % 251)
        await files.writeFile("scratch/big.bin", big)
        const pieces = await collect(files.createReadStream("scratch/big.bin"))
        expect(pieces.map((piece) => piece.byteLength)).toEqual([65_536, 65_536, 18_928])
        expect(new Uint8Array(Buffer.concat(pieces))).toEqual(big)
      })

      it("gives no piece for an empty file", async () => {
        await files.writeFile("scratch/empty", "")
        await expect(collect(files.createReadStream("scratch/empty"))).resolves.toEqual([])
      })

      it("fails when the first piece is asked for, not before", async () => {
        const missing = files.createReadStream("scratch/nope")
        const directory = files.createReadStream("scratch")
        await expect(collect(missing)).rejects.toThrow(new FileSystemError("ENOENT", "scratch/nope"))
        await expect(collect(directory)).rejects.toThrow(new FileSystemError("EISDIR", "scratch"))
      })
    })

    it("replaces text with bytes, and bytes with text", async () => {
      await files.writeFile("scratch/a", "text")
      await files.writeFile("scratch/a", png)
      await expect(files.readFile("scratch/a")).resolves.toEqual(png)
      await files.writeFile("scratch/a", "again")
      await expect(readText(files, "scratch/a")).resolves.toBe("again")
    })
  })
})
