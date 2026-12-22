import type { JSONSchema } from "json-schema-typed"
import type { SandboxError, SandboxResult } from "./Sandbox/types.js"

/**
 * What we answer the model with, in place of what a tool or a script gave back. The wording is all here:
 * `ShapeMode` decides what happens, these say it. Each one tells the model what happened and what to do next.
 */

/**
 * In place of a large result: its schema, where it was saved, and the exact call that reads it.
 * The hint is how the model learns what to do next, so it names the script tool.
 */
export function describeStoredResult(stored: { schema: JSONSchema; path: string; toolName: string }): string {
  const { schema, path, toolName } = stored
  return JSON.stringify({
    schema,
    path,
    hint:
      "The response was large. It was saved as a JSON file, and here is a JSON schema representing its shape. " +
      `To work with the data, call ${toolName} with a script that reads it with JSON.parse(await fs.readFile("${path}", "utf8")).`,
  })
}

/**
 * In place of a file a tool returned: where it is, what it is, how big it is, and how to read it.
 */
export function describeStoredFile(stored: {
  path: string
  mimeType: string | undefined
  size: number
  toolName: string
}): string {
  const { path, mimeType, size, toolName } = stored
  return JSON.stringify({
    path,
    mimeType,
    size,
    hint:
      "The tool returned a file. It was saved, and this is where it is, its type and its size in bytes. " +
      `To work with it, call ${toolName} with a script that reads it with ` +
      `await fs.readFile("${path}"), which gives a Buffer as in Node, or text with the "utf8" or "base64" encoding.`,
  })
}

/**
 * What the model reads when its script ran fine but returned nothing and printed nothing.
 */
const NO_OUTPUT = "The script finished without returning a value. Use `return` to get a result back."

/**
 * One line for the model: what kind of failure, where in the script when we know it, and the message.
 */
function describeFailure(error: SandboxError): string {
  const where = error.line === undefined ? error.kind : `${error.kind}, line ${error.line}`
  return `Script failed (${where}): ${error.message}`
}

/**
 * What a script gave back: its output, or what went wrong, followed by what it printed.
 *
 * A failing script is not an exception for us: the model reads the message and the line, fixes its code
 * and tries again. What the script printed goes back too, on success or not: it's how the model debugs its code.
 *
 * A script doesn't have to return anything. When it didn't print anything either, the model still
 * gets an answer: most of the time it forgot the `return`, so we're saying how to get a result.
 */
export function describeScriptResult(result: SandboxResult): string {
  const output = result.ok ? result.result : describeFailure(result.error)
  const logs =
    result.logs.length === 0
      ? undefined
      : `Logs:\n${result.logs.map((log) => `[${log.level}] ${log.content}`).join("\n")}`

  if (output === undefined) {
    return logs ?? NO_OUTPUT
  }
  return logs === undefined ? output : `${output}\n\n${logs}`
}

/**
 * The start of an output that is too large, and how to get less. The cut is made where the limit
 * falls in the text, going by its share of the tokens.
 */
export function cutOutput(text: string, size: { tokens: number; limit: number; writeDir: string | undefined }): string {
  const { tokens, limit, writeDir } = size
  const save =
    writeDir === undefined ? "" : `, or save the whole value with fs.writeFile in ${writeDir} and return a summary`
  return (
    `${text.slice(0, Math.floor((text.length * limit) / tokens))}\n\n` +
    `[Output cut: it was about ${tokens} tokens, and a script can send back ${limit} at most. ` +
    `Return less: filter, count or aggregate in the script${save}.]`
  )
}
