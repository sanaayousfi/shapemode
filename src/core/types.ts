import type { JSONSchema } from "json-schema-typed"

/**
 * When a schema is returned instead of a response, we need to store in somewhere
 * in order to retrieve it when the agent wants to process it with code.
 */
export interface Store {
  set(key: string, value: string): Promise<void>

  /**
   * Resolves to `undefined` when nothing is stored under this key.
   */
  get(key: string): Promise<string | undefined>
}

/**
 * Runs scripts written by the model. Those scripts are untrusted: an implementation must isolate them
 * from the host process and respect the limits it's given.
 */
export interface Sandbox {
  run(input: SandboxInput): Promise<SandboxResult>
}

export type SandboxInput = {
  /**
   * Body of an async JavaScript function. Must `return` a JSON value.
   * The sandbox must expose a function named `GET_DATA_FUNCTION_NAME` to it, backed by `getData`.
   */
  code: string

  /**
   * Reads a stored tool result, as JSON text. The sandbox parses it on its side and hands the
   * value to the script. Rejects with a message written for the model when the id is unknown.
   */
  getData: (id: string) => Promise<string>
  limits: SandboxLimits
}

/**
 * How much a single script is allowed to consume.
 */
export type SandboxLimits = {
  timeoutMs?: number
  memoryBytes?: number
}

/**
 * A sandbox never throws for a failing script, it reports it here.
 * `logs` holds whatever the script printed along the way.
 */
export type SandboxResult =
  { ok: true; json: string; logs: string[] } | { ok: false; error: SandboxError; logs: string[] }

/**
 * Why a script failed. The message is shown to the model so it can fix its code.
 */
export type SandboxError = {
  kind: "syntax" | "runtime" | "timeout" | "memory" | "not_serializable"
  message: string
  line?: number
}

/**
 * Everything that can be tuned. All of it is optional for the user:
 * the default of each option is written next to it.
 */
export type ShapeModeOptions = {
  /**
   * Where large results are kept. Defaults to an in-memory store.
   * */
  store: Store

  /**
   * Runs model-written scripts. Defaults to a sandbox that evaluates them inside the host process:
   * fine to try things out, but it isolates nothing. Provide a real one before going to production.
   * */
  sandbox: Sandbox

  /**
   * Results at or below this many tokens are returned by value. Default 2000.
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
   * Limits of the code execution runtime. Defaults to a 30s timeout and no memory cap.
   * The default sandbox can't enforce a memory cap, and its timeout doesn't stop a synchronous loop.
   */
  sandboxLimits: SandboxLimits

  /**
   * Name of the tool the model calls to run a script. Default "run_script".
   */
  toolName: string
}

/**
 * What the model sends when it calls the script tool.
 */
export interface RunScriptInput {
  /** Body of an async function. Reads stored results with the `GET_DATA_FUNCTION_NAME` function. */
  code: string
}

/**
 * What `handleToolResult` decided. `content` is always the text to give to the model.
 */
export type ToolResultOutcome =
  /** The result was stored. `content` holds its schema, its id and a hint for the model. */
  | { shaped: true; content: string; id: string; schema: JSONSchema }
  /**
   * The result is returned as is: it was small, it was not a JSON object or array,
   * or its schema would not have saved enough.
   */
  | { shaped: false; content: string; reason: "below_threshold" | "not_object_or_array" | "schema_too_large" }
  /** Something failed. The result is returned as is so the tool call still succeeds. */
  | { shaped: false; content: string; reason: "error"; error: unknown }
