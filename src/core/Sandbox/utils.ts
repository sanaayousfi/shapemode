import { posix } from "node:path"
import type { FileSystem } from "../FileSystem/types.js"
import { ENCODINGS, FORBIDDEN_CHARACTERS } from "./constants.js"
import type { Encoding } from "./types.js"

/**
 * The directories a script can reach: results first, then the write directory if there's one.
 */
export function getDirectories(fs: FileSystem): string[] {
  return fs.writeDir === undefined ? [fs.resultsDir] : [fs.resultsDir, fs.writeDir]
}

/**
 * Where files are, in one sentence, for the model.
 */
export function describeLayout(fs: FileSystem): string {
  const { resultsDir, writeDir } = fs
  const where =
    writeDir === undefined ? `${resultsDir} (read-only)` : `${resultsDir} (read-only) and ${writeDir} (writable)`
  return `Files are in ${where}.`
}

/**
 * Turns a path written by a script into the path we give to the file system, for a file as well as
 * for a directory: no slash at either end, no `.`, no `..`, no doubled slash. `/scratch/`,
 * `scratch` and `./scratch/reports/..` all become `scratch`. The root becomes an empty string.
 *
 * A path is refused, with a message written for the model, when:
 * - it holds a backslash or a control character. They mean nothing here, but a file system on
 *   a Windows disk reads a backslash as a separator, which would be a way out of the directories.
 * - once cleaned up, it's neither the root nor one of the directories a script can reach
 *   nor something inside one of them. A `..` that climbs out ends up at the front of the path, so it's caught here.
 *
 * Whether the path is a file or a directory, and whether it exists, is for the file system to say.
 */
export function toFileSystemPath(fs: FileSystem, given: string): string {
  if (FORBIDDEN_CHARACTERS.test(given)) {
    throw new Error(`Invalid path: ${JSON.stringify(given)}. A path can't hold a backslash or a control character.`)
  }

  const path = posix
    .normalize(given)
    .replace(/^\/|\/$/g, "")
    .replace(/^\.$/, "")
  const reachable =
    path === "" || getDirectories(fs).some((directory) => path === directory || path.startsWith(`${directory}/`))
  if (!reachable) {
    throw new Error(`No such file or directory: ${given}. ${describeLayout(fs)}`)
  }
  return path
}

/**
 * A script can throw anything, not only errors, and so can a file system. This message is shown to the model.
 */
export function toMessage(error: unknown): string {
  return typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error)
}

/**
 * The encoding a script asked for, or the one Node uses when none is given: a buffer when reading,
 * text when writing a string.
 */
export function toEncoding(given: unknown, fallback: Encoding): Encoding {
  if (given === undefined || given === null) {
    return fallback
  }
  const encoding = typeof given === "string" ? ENCODINGS[given.toLowerCase()] : undefined
  if (encoding === undefined) {
    throw new Error(`Unknown encoding: ${JSON.stringify(given)}. Use "utf-8", "base64" or "buffer".`)
  }
  return encoding
}

/**
 * True for a position in a file: a whole number of bytes, from 0.
 */
export function isPosition(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

/**
 * The text of a file. Bytes that are not text (an image, a PDF) would come out as garbage:
 * we're saying how to read them instead.
 */
export function toText(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${path} is not UTF-8 text: read it without an encoding, or with "base64".`)
  }
}

/**
 * The same bytes as base64 text, without copying them first.
 */
export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
}

/**
 * What a script wants to put in a file, as the file system takes it: text or bytes.
 * `usage` names the call, for the message the model reads when the data is not something we can write.
 */
export function toContent(data: unknown, encoding: Encoding, usage: string): string | Uint8Array {
  if (data instanceof Uint8Array) {
    return data
  }
  if (typeof data !== "string") {
    throw new Error(`${usage}: data must be a string or bytes (a Uint8Array or an ArrayBuffer).`)
  }
  if (encoding === "utf-8") {
    return data
  }
  if (encoding === "buffer") {
    throw new Error(`${usage}: "buffer" is for bytes. For a string, use "utf-8" or "base64".`)
  }

  /**
   * Node decodes whatever it's given and skips what it doesn't understand: a file would be written
   * with the wrong content and nobody would know.
   */
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new Error(`${usage}: data is not valid base64.`)
  }
  return Buffer.from(data, "base64")
}
