/**
 * Why a call on a file system failed, with the names Node uses:
 * - `ENOENT`: there is no such file, or no such directory.
 * - `EISDIR`: the path is a directory, and the call is one for files.
 * - `ENOTDIR`: the path is a file, and the call needs a directory: listing it, or writing a file under it.
 */
export type FileSystemErrorCode = "ENOENT" | "EISDIR" | "ENOTDIR"

const MEANINGS: Record<FileSystemErrorCode, string> = {
  ENOENT: "no such file or directory",
  EISDIR: "is a directory",
  ENOTDIR: "not a directory",
}

/**
 * What a file system rejects with when a call is used on the wrong thing. It says what is wrong
 * and where, not how to tell the model: the wording is done in one place, for every file system.
 */
export class FileSystemError extends Error {
  public readonly code: FileSystemErrorCode

  /** The path the error is about, as the file system received it. */
  public readonly path: string

  public constructor(code: FileSystemErrorCode, path: string) {
    super(`${code}: ${MEANINGS[code]}, ${path}`)
    this.name = "FileSystemError"
    this.code = code
    this.path = path
  }
}
