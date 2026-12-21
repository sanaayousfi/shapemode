import type { JSONSchema } from "json-schema-typed"
import type { FileSystem } from "./FileSystem/types.js"
import type { Sandbox } from "./Sandbox/Sandbox.js"

/**
 * Everything that can be tuned. All of it is optional for the user:
 * the default of each option is written next to it.
 */
export type ShapeModeOptions = {
  /**
   * Where files are kept: large results and what scripts write. Defaults to memory.
   * */
  fileSystem: FileSystem

  /**
   * Runs model-written scripts. Defaults to QuickJS, a JavaScript engine compiled to WebAssembly:
   * a script has no access to the host process, and both limits below are enforced.
   * */
  sandbox: Sandbox

  /**
   * Results at or below this many tokens are returned by value. Default 5000.
   * */
  threshold: number

  /**
   * A schema is returned only if it costs at most this share of the data. Default 0.5.
   * */
  maxRatio: number

  /**
   * Token counter. If not provided, we'll just divide the length by 3.
   * */
  estimateTokens: (text: string) => number

  /**
   * Name of the tool the model calls to run a script. Default "run_script".
   */
  toolName: string

  /**
   * Whether an image a tool returns is saved like any other file, and replaced by its path, type and size.
   * Default true. Set it to false for a model that looks at images: they then stay in the result.
   */
  storeImages: boolean
}

/**
 * What `handleToolResult` decided. `content` is always the text to give to the model.
 */
export type ToolResultOutcome =
  /** The result was stored. `content` holds its schema, the path scripts read it at and a hint for the model. */
  | { shaped: true; content: string; id: string; path: string; schema: JSONSchema }
  /**
   * The result is returned as is: it was small, it was not a JSON object or array,
   * or its schema would not have saved enough.
   */
  | { shaped: false; content: string; reason: "below_threshold" | "not_object_or_array" | "schema_too_large" }
  /** Something failed. The result is returned as is so the tool call still succeeds. */
  | { shaped: false; content: string; reason: "error"; error: unknown }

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
 */
export type ToolFileOutcome =
  | { stored: true; content: string; id: string; path: string; size: number; mimeType: string | undefined }
  /** The file is an image, and images are left in the result (`storeImages` is false). */
  | { stored: false; reason: "image" }
  /** Something failed. The caller keeps the file where it was, so the tool call still succeeds. */
  | { stored: false; reason: "error"; error: unknown }
