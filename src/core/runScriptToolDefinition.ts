import { z } from "zod"
import type { Feature } from "./Features/Feature.js"
import type { FileSystem } from "./FileSystem/types.js"

/**
 * The name the model sees. Users can change it via options, for instance if it clashes with one of their tools.
 */
export const DEFAULT_RUN_SCRIPT_TOOL_NAME = "run_script"

/**
 * How the script tool is presented to the model: its name, the description the model reads,
 * and the schema of its input. This is only the definition, there's no handler in it:
 * each framework adapter builds its own tool from it, with `ShapeMode.runScript` as the handler.
 */
export type RunScriptToolDefinition = {
  name: string
  description: string
  schema: z.ZodObject<{ code: z.ZodString }>
}

/**
 * Returns the definition of the script tool for a given name. The description is the only documentation
 * the model gets, so it explains what a script needs: it's async, it must return, where the files are,
 * and the few calls it has to read, write and filter them.
 */
export function getRunScriptToolDefinition(
  name: string,
  fileSystem: FileSystem,
  features: readonly Feature[],
): RunScriptToolDefinition {
  const resultsDir = fileSystem.resultsDir
  const writeDir = fileSystem.writeDir

  const writeDirLine =
    writeDir !== undefined
      ? `A script can keep files for later scripts in ${writeDir}: \`await fs.writeFile("${writeDir}/open.json", JSON.stringify(rows))\`.\n`
      : ""

  // What a feature does is told by the feature itself, one line each.
  const featureLines = features.map(({ doc }) => (doc === undefined ? "" : `${doc}\n`)).join("")

  const description = `Run JavaScript against stored tool results.
The code is the body of an async function. It can return a value or not: a returned string comes back as it is, anything else as JSON.
Tool results are read-only files in ${resultsDir}: \`JSON.parse(await fs.readFile("${resultsDir}/<id>", "utf8"))\`.
${writeDirLine}\`fs\` works as in Node, is asynchronous and has only \`readFile(path, encoding)\`, \`writeFile(path, data, encoding)\`, \`readdir(path)\`, \`stat(path)\` (size in bytes), \`unlink(path)\` and \`createReadStream(path, options)\`.
The encoding is "utf8" or "base64". Without one, \`readFile\` returns a Buffer, for a file that is not text; \`writeFile\` takes a string or bytes. \`Buffer.from\`, \`Buffer.concat\` and \`buffer.toString(encoding)\` are available.
For a file too large to load, \`for await (const chunk of fs.createReadStream(path, { encoding, start, end, highWaterMark }))\` reads it in chunks.
${featureLines}The result contains the return value first, then anything the code printed with \`console.log\`.`

  return {
    name,
    description,
    schema: z.object({
      code: z
        .string()
        .describe(
          `Async function body, e.g. \`const rows = JSON.parse(await fs.readFile("${resultsDir}/<id>", "utf8")); return rows.length\``,
        ),
    }),
  }
}
