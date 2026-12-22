import { FileSystemError } from "./FileSystemError.js"
import { FORBIDDEN_CHARACTERS } from "./paths.js"
import type { FileSystem } from "./types.js"

/**
 * A view of a file system that only holds the files of one scope: a conversation, a user, an agent run.
 * Several views share one file system without seeing each other's files, which is how one store
 * serves many conversations.
 *
 * The view has the same two directories as the file system it's built on. Underneath, its files sit
 * in a directory of their own inside each of them: `tool-results/call_1` in the scope `thread-42`
 * is `tool-results/thread-42/call_1`. Whoever uses the view never sees that name, also in a `FileSystemError`.
 *
 * The scope is the name of that directory: no slash, no backslash, no control character, and not `.` or `..`.
 */
export class ScopedFileSystem implements FileSystem {
  public readonly resultsDir: string
  public readonly writeDir?: string

  private readonly base: FileSystem
  private readonly scope: string

  public constructor(base: FileSystem, scope: string) {
    if (scope === "" || scope === "." || scope === ".." || scope.includes("/") || FORBIDDEN_CHARACTERS.test(scope)) {
      throw new Error(`Invalid scope: ${JSON.stringify(scope)}. It must be the name of a single directory.`)
    }
    this.base = base
    this.scope = scope
    this.resultsDir = base.resultsDir
    if (base.writeDir !== undefined) {
      this.writeDir = base.writeDir
    }
  }

  public readFile(path: string): Promise<Uint8Array> {
    return this.reach(path, (inside) => this.base.readFile(inside))
  }

  public async *createReadStream(path: string, options?: { start?: number; end?: number }): AsyncGenerator<Uint8Array> {
    const inside = this.toBase(path)
    try {
      yield* this.base.createReadStream(inside, options)
    } catch (error) {
      throw this.toError(error)
    }
  }

  public writeFile(path: string, content: string | Uint8Array): Promise<void> {
    return this.reach(path, (inside) => this.base.writeFile(inside, content))
  }

  public async readdir(path: string): Promise<string[]> {
    // The two directories always exist, also in a scope that holds nothing yet. Underneath, the directory
    // of the scope is only there once it has a file: we're looking for it before listing it.
    if (this.directories.includes(path) && !(await this.base.readdir(path)).includes(this.scope)) {
      return []
    }
    return this.reach(path, (inside) => this.base.readdir(inside))
  }

  public stat(path: string): Promise<{ size: number }> {
    return this.reach(path, (inside) => this.base.stat(inside))
  }

  public unlink(path: string): Promise<void> {
    return this.reach(path, (inside) => this.base.unlink(inside))
  }

  private get directories(): string[] {
    return this.writeDir === undefined ? [this.resultsDir] : [this.resultsDir, this.writeDir]
  }

  /**
   * Makes a call on the file system underneath, with the path as it is there.
   */
  private async reach<T>(path: string, call: (inside: string) => Promise<T>): Promise<T> {
    const inside = this.toBase(path)
    try {
      return await call(inside)
    } catch (error) {
      throw this.toError(error)
    }
  }

  /**
   * The path underneath: the scope comes right after the directory.
   */
  private toBase(path: string): string {
    for (const directory of this.directories) {
      if (path === directory || path.startsWith(`${directory}/`)) {
        return `${directory}/${this.scope}${path.slice(directory.length)}`
      }
    }
    throw new FileSystemError("ENOENT", path)
  }

  /**
   * An error of the file system underneath names its own paths. Whoever uses the view gets the path
   * it knows. Any other error is passed on as it is.
   */
  private toError(error: unknown): unknown {
    if (!(error instanceof FileSystemError)) {
      return error
    }
    for (const directory of this.directories) {
      const inside = `${directory}/${this.scope}`
      if (error.path === inside || error.path.startsWith(`${inside}/`)) {
        return new FileSystemError(error.code, `${directory}${error.path.slice(inside.length)}`)
      }
    }
    return error
  }
}
