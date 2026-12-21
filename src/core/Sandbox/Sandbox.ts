import type { FileSystem } from "../FileSystem/types.js"
import { applyJqFilter } from "../JQFilter/applyJqFilter.js"
import { FEATURES } from "./constants.js"
import type { SandboxError, SandboxInput, SandboxLimits, SandboxResult } from "./types.js"
import { getDirectories, isPosition, toBase64, toContent, toEncoding, toFileSystemPath, toText } from "./utils.js"

/**
 * This is the base class for all code execution sandboxes.
 * Its internals mostly handle errors and file system security (read and write acess).
 */
export abstract class Sandbox {
  protected readonly fileSystem: FileSystem
  protected readonly timeoutMs: number
  protected readonly memoryBytes: number

  /**
   * The failures every sandbox reports the same way, whatever runs the script:
   * the model reads these messages, so they don't depend on the engine.
   */
  protected readonly failures: {
    timedOut: SandboxError
    outOfMemory: SandboxError
    notSerializable: SandboxError
    binary: SandboxError
    neverSettles: SandboxError
  }

  /**
   * A sandbox is built on the file system its scripts work with. It must be the one `ShapeMode`
   * saves results in, or scripts won't find them.
   */
  public constructor(fileSystem: FileSystem, limits?: SandboxLimits) {
    const { memoryBytes = Number.POSITIVE_INFINITY, timeoutMs = 30000 } = limits ?? {}
    this.fileSystem = fileSystem
    this.timeoutMs = timeoutMs
    this.memoryBytes = memoryBytes
    this.failures = {
      timedOut: { kind: "timeout", message: `The script did not finish within ${timeoutMs}ms.` },
      outOfMemory: { kind: "memory", message: "The script ran out of memory." },
      notSerializable: { kind: "not_serializable", message: "The returned value can't be written as JSON." },
      binary: { kind: "not_serializable", message: "Binary data can't be returned: return text or a JSON value." },
      neverSettles: { kind: "runtime", message: "The script awaits a promise that never settles." },
    }
  }

  /**
   * Makes one of the calls a script has on the file system, and resolves to what to give back
   * to the script: text, bytes for a file read as a buffer, or `undefined` when the call has nothing to say.
   *
   * Two rules are applied here, before the file system sees anything: a path stays inside the directories
   * a script can reach, and only the write directory can be changed. The rest is the file system's:
   * a missing file, a directory read as a file. Its errors go to the model as they are.
   *
   * The arguments are given as the script wrote them, whatever they are, and they're checked here too.
   * A sandbox brings over strings as strings, numbers as numbers and bytes as a `Uint8Array`.
   *
   * A file is bytes for the file system. What a script reads and writes depends on the encoding
   * it names, as with Node's `fs`: without one, reading gives the bytes and a string is written as text.
   */
  protected async callFeature(
    name: (typeof FEATURES)[number]["name"],
    args: unknown[],
  ): Promise<string | Uint8Array | undefined> {
    const { strings, usage } = FEATURES.find((call) => call.name === name) as (typeof FEATURES)[number]
    const [firstArg, secondArg] = args as [string, string]
    if (args.length < strings || args.slice(0, strings).some((arg) => typeof arg !== "string")) {
      throw new Error(`${usage}: ${strings === 1 ? "path must be a string" : "every argument must be a string"}.`)
    }

    switch (name) {
      case "readFile": {
        const path = this.toFilePath(firstArg)
        const encoding = toEncoding(args[1], "buffer")
        const bytes = await this.fileSystem.readFile(path)
        if (encoding === "buffer") {
          return bytes
        }
        return encoding === "base64" ? toBase64(bytes) : toText(bytes, firstArg)
      }
      case "writeFile": {
        const path = this.toWritablePath(firstArg)
        await this.fileSystem.writeFile(path, toContent(args[1], toEncoding(args[2], "utf-8"), usage))
        return undefined
      }
      case "read": {
        /**
         * A part of a file, from one byte to another, both included. The file system gives it in pieces,
         * as many as it likes: the script asked for this much, so it gets it in one.
         */
        const path = this.toFilePath(firstArg)
        const [, start, end] = args
        if (!isPosition(start) || !isPosition(end) || start > end) {
          throw new Error(`${usage}: start and end must be whole numbers from 0, with start <= end.`)
        }
        const pieces: Uint8Array[] = []
        for await (const piece of this.fileSystem.createReadStream(path, { start, end })) {
          pieces.push(piece)
        }
        return Buffer.concat(pieces)
      }
      case "readdir": {
        /**
         * The root is ours, not the file system's: it holds the directories a script can reach.
         */
        const path = toFileSystemPath(this.fileSystem, firstArg)
        return JSON.stringify(
          path === "" ? getDirectories(this.fileSystem) : (await this.fileSystem.readdir(path)).sort(),
        )
      }
      case "stat":
        return JSON.stringify(await this.fileSystem.stat(this.toFilePath(firstArg)))
      case "unlink":
        await this.fileSystem.unlink(this.toWritablePath(firstArg))
        return undefined
      case "jq":
        /**
         * We're reading the file ourselves, under the same rules as `readFile`: jq only gets the text.
         */
        return applyJqFilter(toText(await this.fileSystem.readFile(this.toFilePath(firstArg)), firstArg), secondArg)
    }
  }

  /**
   * The path to give to the file system for a call on a file. The root is the one directory
   * the file system doesn't know about, so we're the ones saying it's not a file.
   */
  private toFilePath(given: string): string {
    const path = toFileSystemPath(this.fileSystem, given)
    if (path === "") {
      throw new Error(`${given} is a directory: use fs.readdir.`)
    }
    return path
  }

  /**
   * Same, for a call that changes something: only the write directory takes them.
   */
  private toWritablePath(given: string): string {
    const path = this.toFilePath(given)
    const { writeDir } = this.fileSystem
    if (writeDir === undefined) {
      throw new Error("Files are read-only: a script can't write or delete.")
    }
    if (path !== writeDir && !path.startsWith(`${writeDir}/`)) {
      throw new Error(`${this.fileSystem.resultsDir} is read-only: use ${writeDir} instead.`)
    }
    return path
  }

  abstract run(input: SandboxInput): Promise<SandboxResult>
}
