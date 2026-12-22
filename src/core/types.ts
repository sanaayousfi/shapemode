import type { JSONSchema } from "json-schema-typed"
import type { Feature } from "./Features/Feature.js"
import type { FileSystem } from "./FileSystem/types.js"
import type { Sandbox } from "./Sandbox/Sandbox.js"

/**
 * Everything that can be tuned. All of it is optional: the default of each option is written next to it.
 */
export type ShapeModeOptions = {
  /**
   * Where files are kept: large results and what scripts write. Defaults to memory.
   * */
  fileSystem?: FileSystem

  /**
   * Runs model-written scripts. Defaults to QuickJS, a JavaScript engine compiled to WebAssembly:
   * a script has no access to the host process, and its time and memory are limited.
   * A sandbox holds no files: it works on `fileSystem`, whichever it is.
   * */
  sandbox?: Sandbox

  /**
   * Results at or below this many tokens are returned by value. Default 5000.
   * The output of a script is cut at the same size.
   * */
  threshold?: number

  /**
   * A schema is returned only if it costs at most this share of the data. Default 0.5.
   * */
  maxRatio?: number

  /**
   * Token counter. If not provided, we'll just divide the length by 3.
   * */
  estimateTokens?: (text: string) => number

  /**
   * Name of the tool the model calls to run a script. Default "run_script".
   */
  toolName?: string

  /**
   * What scripts can call on top of `fs` and `jq`: your own functions, answered outside the sandbox.
   * One named like a built-in feature takes its place. Default none.
   */
  features?: readonly Feature[]

  /**
   * Whether an image a tool returns is saved like any other file, and replaced by its path, type and size.
   * Default true. Set it to false for a model that looks at images: they then stay in the result.
   */
  storeImages?: boolean
}

/**
 * The options once every default is filled in: what the code works with.
 */
export type ResolvedOptions = Required<ShapeModeOptions>

/**
 * What comes back when nothing was stored: the caller keeps what the tool returned, as it is.
 * When something failed, the error is there for the caller to log: a tool call that succeeded
 * never fails because of us.
 */
type NotStored<Reason extends string> =
  { stored: false; reason: Reason } | { stored: false; reason: "error"; error: unknown }

/**
 * What `handleToolResult` decided. When the result was stored, `content` is the text to give to the model
 * in its place: its schema, the path scripts read it at and a hint.
 *
 * It's not stored when it was small, when it was not a JSON object or array,
 * or when its schema would not have saved enough.
 */
export type ToolResultOutcome =
  | { stored: true; content: string; id: string; path: string; schema: JSONSchema }
  | NotStored<"below_threshold" | "not_object_or_array" | "schema_too_large">

/**
 * A file a tool returned: an image, a PDF, a CSV. `mimeType` says what it is, when the tool told us.
 */
export type ToolFile = {
  data: Uint8Array
  mimeType?: string | undefined
}

/**
 * What `handleToolFile` did with a file. When it was stored, `content` is the text to give to the model
 * in place of the file: its path, its type and its size.
 *
 * It's not stored when it is an image and images are left in the result (`storeImages` is false).
 */
export type ToolFileOutcome =
  | { stored: true; content: string; id: string; path: string; size: number; mimeType: string | undefined }
  | NotStored<"image">
