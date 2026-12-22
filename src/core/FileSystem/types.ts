/**
 * This is where tool results that match the creteria for storing are kept.
 * Agents have access to everything in the file system in readonly.
 * You can allow writing in a dedicated directory by providing the "writeDir" option.
 *
 * Paths have no slash at either end, no `.`, no `..`, no backslash and no control character,
 * and always start with `resultsDir` or `writeDir`: `tool-results/call_1`, `scratch/reports/open.json`.
 * A path is a literal name: never use it as a pattern (glob, SQL LIKE, Redis KEYS).
 *
 * A file is bytes, whatever it holds: JSON, a CSV, an image, a PDF. Text is given as a string
 * for convenience, and is stored as UTF-8.
 *
 * Using a call on the wrong thing is yours to report: reject with a `FileSystemError`, which says
 * what is wrong (`ENOENT`, `EISDIR`, `ENOTDIR`) and on which path. The model is told in the same words
 * whatever the file system. Any other error (the store is down) reaches the model with its own message.
 */
export interface FileSystem {
  /**
   * The content of a file, as bytes: text comes back as its UTF-8 bytes.
   * Rejects when there is no such file, or when the path is a directory.
   */
  readFile(path: string): Promise<Uint8Array>

  /**
   * The content of a file, or of a part of it, in pieces: this is how a file too big for a script's memory
   * gets read. `start` and `end` are positions in bytes, counted from 0, and `end` is included, as with Node's
   * `fs.createReadStream`: `{ start: 0, end: 9 }` is the first 10 bytes. Without them, the whole file.
   * A range that goes past the end of the file gives what there is, and nothing when it starts after it.
   *
   * The pieces can be of any size. Fails, when the first piece is asked for, if there is no such file
   * or if the path is a directory.
   */
  createReadStream(path: string, options?: { start?: number; end?: number }): AsyncIterable<Uint8Array>

  /**
   * Creates a file, or replaces it. The content is either bytes, or text to store as UTF-8.
   * Directories don't have to be created first.
   */
  writeFile(path: string, content: string | Uint8Array): Promise<void>

  /**
   * The names of what a directory holds directly, files and directories, in any order.
   * `resultsDir` and `writeDir` always exist: empty, they resolve to `[]`.
   * Rejects when there is no such directory, or when the path is a file.
   */
  readdir(path: string): Promise<string[]>

  /** The size of a file in bytes. Rejects when there is no such file, or when the path is a directory. */
  stat(path: string): Promise<{ size: number }>

  /** Deletes a file. Rejects when there is no such file, or when the path is a directory. */
  unlink(path: string): Promise<void>

  /** The name of the directory that stores tool results. */
  resultsDir: string
  /** The name of a directory where we allow agents to write data. */
  writeDir?: string
}
