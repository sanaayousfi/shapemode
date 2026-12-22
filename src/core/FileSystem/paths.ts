import { posix } from "node:path"
import type { FileSystem } from "./types.js"

/**
 * What a path can't hold: a backslash, and the control characters (null byte, new line, tab...).
 * Everything else is allowed in a name: spaces, accents, punctuation.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we're looking for.
export const FORBIDDEN_CHARACTERS = /[\\\u0000-\u001f\u007f]/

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
export function parsePath(fs: FileSystem, given: string): string {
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
