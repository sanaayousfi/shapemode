import { toMessage } from "../../errors.js"
import type { SandboxError } from "../types.js"

/**
 * The script is the body of a function we build, and QuickJS counts lines from the top of that function:
 * its header takes two lines, so line 1 of the script is line 3 for QuickJS.
 */
const HEADER_LINES = 2

/**
 * Where an error comes from, as QuickJS writes it in the stack. A syntax error has the position on its own.
 * At run time, we want the first function of the script in the stack, written between parentheses:
 * a position on its own is one inside a text given to `JSON.parse`, not one in the script.
 */
const POSITION = { syntax: /at <input>:(\d+)/, runtime: /\(<input>:(\d+)/ } as const

/**
 * What the script threw, with the line of the script it comes from when QuickJS knows it.
 * A thrown value that is not an error has no stack, so no line. The line is kept within the script:
 * a syntax error at the very end is reported by QuickJS on the line after the last one.
 */
export function toScriptError(kind: "syntax" | "runtime", thrown: unknown, code: string): SandboxError {
  const message = toMessage(thrown)
  const stack = typeof thrown === "object" && thrown !== null && "stack" in thrown ? String(thrown.stack) : ""
  const position = POSITION[kind].exec(stack)
  if (!position) {
    return { kind, message }
  }
  const line = Math.min(Math.max(Number(position[1]) - HEADER_LINES, 1), code.split("\n").length)
  return { kind, message, line }
}
