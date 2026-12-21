import type { FileSystem } from "./types.js"

/**
 * The size of the pieces a file is read in: 64 KiB, as Node's streams.
 */
const PIECE_BYTES = 64 * 1024

/**
 * Very simple file system that keeps everything in memory. It's used internally as default when none is provided.
 * It's good enough for testing but I wouldn't consider this "prod ready".
 *
 * Only files are kept, under their full path. A directory is never created: it exists as long as
 * a file sits somewhere under it, except for the two top ones, which always exist.
 */
export class InMemoryFileSystem implements FileSystem {
  public readonly resultsDir = "tool-results"
  public readonly writeDir = "scratch"

  private readonly files = new Map<string, Uint8Array>()

  public async readFile(path: string): Promise<Uint8Array> {
    return this.getFile(path)
  }

  public async *createReadStream(
    path: string,
    options: { start?: number; end?: number } = {},
  ): AsyncGenerator<Uint8Array> {
    const bytes = this.getFile(path)
    const { start = 0, end = Number.POSITIVE_INFINITY } = options

    /**
     * Everything is in memory already, so there's nothing to gain from small pieces. We're cutting
     * the way Node does anyway: whoever tests against this sees a file arrive in several pieces.
     */
    const stop = Math.min(end + 1, bytes.byteLength)
    for (let from = start; from < stop; from += PIECE_BYTES) {
      yield bytes.subarray(from, Math.min(from + PIECE_BYTES, stop))
    }
  }

  public async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    if (this.isDirectory(path)) {
      throw new Error(`${path} is a directory: a file can't take its name.`)
    }

    /**
     * A file can't be used as a directory: `scratch/a.txt/b.txt` is refused when `scratch/a.txt` is a file.
     */
    for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
      const parent = path.slice(0, slash)
      if (this.files.has(parent)) {
        throw new Error(`${parent} is a file: it can't hold other files.`)
      }
    }

    /**
     * We're keeping our own copy of the bytes: the caller is free to reuse its buffer afterwards.
     * `slice` wouldn't do: on a Node `Buffer`, it gives a window on the same memory.
     */
    this.files.set(path, typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content))
  }

  public async readdir(path: string): Promise<string[]> {
    if (this.files.has(path)) {
      throw new Error(`${path} is a file: use fs.readFile.`)
    }
    if (!this.isDirectory(path)) {
      throw new Error(`No such directory: ${path}.`)
    }

    /**
     * Only what the directory holds directly: `reports` for `scratch/reports/open.json`, once.
     */
    const prefix = `${path}/`
    const names = new Set<string>()
    for (const file of this.files.keys()) {
      if (file.startsWith(prefix)) {
        names.add(file.slice(prefix.length).split("/", 1)[0] as string)
      }
    }
    return [...names]
  }

  public async stat(path: string): Promise<{ size: number }> {
    return { size: this.getFile(path).byteLength }
  }

  public async unlink(path: string): Promise<void> {
    this.getFile(path)
    this.files.delete(path)
  }

  private isDirectory(path: string): boolean {
    if (path === this.resultsDir || path === this.writeDir) {
      return true
    }
    const prefix = `${path}/`
    return [...this.files.keys()].some((file) => file.startsWith(prefix))
  }

  /**
   * The content of a file, or the error that says why there's none. For a result, the data may be gone:
   * we're saying how to recover.
   */
  private getFile(path: string): Uint8Array {
    const content = this.files.get(path)
    if (content !== undefined) {
      return content
    }
    if (this.isDirectory(path)) {
      throw new Error(`${path} is a directory: use fs.readdir.`)
    }
    const recover = path.startsWith(`${this.resultsDir}/`) ? " It may have expired: call the original tool again." : ""
    throw new Error(`No such file: ${path}.${recover}`)
  }
}
