/**
 * The input of every code execution.
 */
export type SandboxInput = {
  /** Body of an async JavaScript function. It can `return` text or a JSON value, or nothing. */
  code: string
}

/**
 * How much a single script is allowed to consume. Both are optional: a script gets 30 seconds
 * and no memory cap of its own when nothing is given.
 */
export type SandboxLimits = {
  timeoutMs?: number
  memoryBytes?: number
}

/**
 * How a script asks for the content of a file, and how it gives it when writing:
 * as text, as base64 text, or as bytes.
 */
export type Encoding = "utf-8" | "base64" | "buffer"

type LogLevel = "error" | "warn" | "info" | "log" | "debug" | "trace"

export interface Log {
  level: LogLevel
  content: string
}
/**
 * A sandbox never throws for a failing script, it reports it here.
 * `result` is what the script returned: a string as it is, anything else as JSON text,
 * and `undefined` when it returned nothing.
 * `logs` holds whatever the script printed along the way, one entry per call. They are shown to the model.
 */
export type SandboxResult =
  { ok: true; result: string | undefined; logs: Log[] } | { ok: false; error: SandboxError; logs: Log[] }

/**
 * Why a script failed. The message is shown to the model so it can fix its code,
 * with the line of the script it comes from (the first line is 1) when the sandbox knows it.
 */
export type SandboxError = {
  kind: "syntax" | "runtime" | "timeout" | "memory" | "not_serializable"
  message: string
  line?: number
}
