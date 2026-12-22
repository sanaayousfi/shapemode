import { FileSystemError } from "./FileSystemError.js"
import { getDirectories, parsePath } from "./paths.js"
import type { FileSystem } from "./types.js"

/**
 * The calls on files, as their errors name them to the model.
 */
type Operation = "readFile" | "writeFile" | "readdir" | "stat" | "unlink"

/**
 * The gate in front of a file system: every path the model writes, in a script or anywhere else,
 * goes through here before the file system sees it. The file system only stores, the rules are here:
 * - a path is taken as the model wrote it, and stays inside the directories it can reach,
 * - only the write directory can be changed,
 * - what the file system refuses is told to the model in the same words, whatever the file system.
 *
 * A file is bytes for the file system. `readText` is for whoever needs its text.
 */
export class AccessGate {
  private readonly fileSystem: FileSystem

  public constructor(fileSystem: FileSystem) {
    this.fileSystem = fileSystem
  }

  /** The name of the directory that holds tool results. */
  public get resultsDir(): string {
    return this.fileSystem.resultsDir
  }

  /** The name of the directory scripts can write in, if there's one. */
  public get writeDir(): string | undefined {
    return this.fileSystem.writeDir
  }

  /**
   * Refuses a path a script can't read a file at, or can't change with `"write"`. Every call here
   * does it too: this is for a feature that has other arguments to check, and wants the path refused first.
   */
  public check(path: string, access: "read" | "write" = "read"): void {
    access === "write" ? this.parseWritablePath(path) : this.parseFilePath(path)
  }

  public readFile(path: string): Promise<Uint8Array> {
    return this.attempt("readFile", () => this.fileSystem.readFile(this.parseFilePath(path)))
  }

  /**
   * The text of a file. Bytes that are not text are refused, with how to read them instead.
   */
  public async readText(path: string): Promise<string> {
    return toText(await this.readFile(path), path)
  }

  /**
   * A part of a file, from one byte to another, both included. The file system gives it in pieces,
   * as many as it likes: whoever asked for this much gets it in one.
   */
  public read(path: string, start: number, end: number): Promise<Uint8Array> {
    return this.attempt("readFile", async () => {
      const pieces: Uint8Array[] = []
      for await (const piece of this.fileSystem.createReadStream(this.parseFilePath(path), { start, end })) {
        pieces.push(piece)
      }
      return Buffer.concat(pieces)
    })
  }

  public writeFile(path: string, content: string | Uint8Array): Promise<void> {
    return this.attempt("writeFile", () => this.fileSystem.writeFile(this.parseWritablePath(path), content))
  }

  /**
   * The names of what a directory holds, sorted. The root is ours, not the file system's:
   * it holds the directories a script can reach.
   */
  public readdir(path: string): Promise<string[]> {
    return this.attempt("readdir", async () => {
      const directory = parsePath(this.fileSystem, path)
      return directory === "" ? getDirectories(this.fileSystem) : (await this.fileSystem.readdir(directory)).sort()
    })
  }

  public stat(path: string): Promise<{ size: number }> {
    return this.attempt("stat", () => this.fileSystem.stat(this.parseFilePath(path)))
  }

  public unlink(path: string): Promise<void> {
    return this.attempt("unlink", () => this.fileSystem.unlink(this.parseWritablePath(path)))
  }

  /**
   * The path to give to the file system for a call on a file. The root is the one directory
   * the file system doesn't know about, so we're the ones saying it's not a file.
   */
  private parseFilePath(given: string): string {
    const path = parsePath(this.fileSystem, given)
    if (path === "") {
      throw new Error(`${given} is a directory: use fs.readdir.`)
    }
    return path
  }

  /**
   * Same, for a call that changes something: only the write directory takes them.
   */
  private parseWritablePath(given: string): string {
    const path = this.parseFilePath(given)
    const { resultsDir, writeDir } = this.fileSystem
    if (writeDir === undefined) {
      throw new Error("Files are read-only: a script can't write or delete.")
    }
    if (path !== writeDir && !path.startsWith(`${writeDir}/`)) {
      throw new Error(`${resultsDir} is read-only: use ${writeDir} instead.`)
    }
    return path
  }

  /**
   * Makes a call on the file system. What it refuses comes back as a message for the model.
   */
  private async attempt<T>(operation: Operation, call: () => Promise<T>): Promise<T> {
    try {
      return await call()
    } catch (error) {
      throw error instanceof FileSystemError ? new Error(this.describe(error, operation)) : error
    }
  }

  /**
   * What the model reads for a refusal of the file system: what is wrong, and what to do instead.
   * For a result, the data may be gone: we're saying how to recover.
   */
  private describe({ code, path }: FileSystemError, operation: Operation): string {
    const listing = operation === "readdir"
    switch (code) {
      case "ENOENT": {
        if (listing) {
          return `No such directory: ${path}.`
        }
        const expired = path.startsWith(`${this.resultsDir}/`)
        return `No such file: ${path}.${expired ? " It may have expired: call the original tool again." : ""}`
      }
      case "EISDIR":
        return operation === "writeFile"
          ? `${path} is a directory: a file can't take its name.`
          : `${path} is a directory: use fs.readdir.`
      case "ENOTDIR":
        return listing ? `${path} is a file: use fs.readFile.` : `${path} is a file: it can't hold other files.`
    }
  }
}

/**
 * The text of a file. Bytes that are not text (an image, a PDF) would come out as garbage:
 * we're saying how to read them instead.
 */
function toText(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${path} is not UTF-8 text: read it without an encoding, or with "base64".`)
  }
}
