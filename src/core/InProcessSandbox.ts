import { GET_DATA_FUNCTION_NAME } from "./runScriptToolDefinition.js"
import type { Sandbox, SandboxError, SandboxInput, SandboxResult } from "./types.js"

/**
 * The constructor behind every `async function`. It builds a function from text, like `eval` does,
 * except the code only sees the global scope and the arguments we name: none of our local variables.
 * It isn't a global, so we're borrowing it from one of our own async functions.
 */
const AsyncFunction = Object.getPrototypeOf(withTimeout).constructor as new (
  ...parametersThenBody: string[]
) => (...args: unknown[]) => Promise<unknown>

/**
 * The `console` methods a script can call. What they receive ends up in the logs, not in our terminal.
 */
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const

/**
 * Runs scripts in the same process as the agent, by evaluating them. It's the default for now,
 * so the library works out of the box while the real sandbox (QuickJS) is being written.
 *
 * This is NOT a security boundary, and it must not be used with tools that return data you don't trust.
 * A script runs with the full power of the host process: it can read `process.env`, import modules,
 * reach the network. On top of that:
 * - a script stuck in a synchronous loop (`while (true) {}`) can't be stopped, it freezes the process,
 * - the timeout only stops us from waiting, the script itself keeps running in the background,
 * - the memory cap is ignored, there's no way to enforce it here.
 */
export class InProcessSandbox implements Sandbox {
  public async run(input: SandboxInput): Promise<SandboxResult> {
    const logs: string[] = []

    /**
     * The script's `console` is ours: we're collecting what it prints instead of letting it
     * write to the host's output.
     */
    const scriptConsole = Object.fromEntries(
      CONSOLE_METHODS.map((method) => [
        method,
        (...values: unknown[]): void => {
          logs.push(values.map((value) => (typeof value === "string" ? value : toJson(value))).join(" "))
        },
      ]),
    )

    /**
     * The script reads stored results through this. The data is parsed here on every call,
     * so two reads of the same id give two separate objects: a script can't corrupt what we stored.
     */
    const getData = async (id: string): Promise<unknown> => JSON.parse(await input.getData(id))

    /**
     * Building the function is where a syntax error shows up, before anything runs.
     */
    let script: (...args: unknown[]) => Promise<unknown>
    try {
      script = new AsyncFunction(GET_DATA_FUNCTION_NAME, "console", input.code)
    } catch (error) {
      return { ok: false, error: { kind: "syntax", message: toMessage(error) }, logs }
    }

    /**
     * Now we're running it, and we're not waiting longer than the timeout.
     */
    let value: unknown
    try {
      value = await withTimeout(script(getData, scriptConsole), input.limits.timeoutMs)
    } catch (error) {
      const failure: SandboxError =
        error instanceof TimeoutError
          ? { kind: "timeout", message: error.message }
          : { kind: "runtime", message: toMessage(error) }
      return { ok: false, error: failure, logs }
    }

    /**
     * The output goes back to the model as JSON text. A script that returns nothing,
     * or something JSON can't hold (a function, a circular object), gets told so.
     */
    const json = toJson(value)
    if (json === undefined) {
      return {
        ok: false,
        error: { kind: "not_serializable", message: "The script must `return` a JSON value." },
        logs,
      }
    }

    return { ok: true, json, logs }
  }
}

/**
 * Thrown by `withTimeout`, so we can tell a script that took too long from a script that failed.
 */
class TimeoutError extends Error {
  public constructor(timeoutMs: number) {
    super(`The script did not finish within ${timeoutMs}ms.`)
  }
}

/**
 * Waits for the script, but not forever. Without a timeout, we're simply waiting for it.
 */
async function withTimeout(running: Promise<unknown>, timeoutMs: number | undefined): Promise<unknown> {
  if (timeoutMs === undefined) {
    return running
  }

  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(timeoutMs)), timeoutMs)
  })

  /**
   * Whoever finishes first wins. The timer is cleared either way,
   * otherwise it would keep the process alive for nothing.
   */
  try {
    return await Promise.race([running, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * JSON text of a value, or `undefined` when JSON can't represent it.
 */
function toJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)
  } catch {
    return undefined
  }
}

/**
 * A script can throw anything, not only errors. This message is shown to the model.
 */
function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
