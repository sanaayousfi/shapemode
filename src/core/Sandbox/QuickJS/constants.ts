/**
 * WebAssembly memory is counted in pages of 64 KiB.
 */
export const PAGE_BYTES = 65536

/**
 * What the QuickJS build asks for before it runs anything: 16 MiB. A VM can't be smaller than this,
 * so a memory cap below it is rounded up to it.
 */
export const INITIAL_PAGES = 256

/**
 * The most a VM is ever allowed to hold, with or without a cap from the user: 512 MiB.
 * WebAssembly itself stops at 2 GiB, and we're staying well under it so that there's always room
 * left to hand a stored result to the script.
 */
export const MAX_PAGES = 8192

/**
 * How deep a script can go: 256 KiB of stack, where QuickJS throws an error the script can catch.
 * It's well under the stack of the WebAssembly build, which a script must never reach.
 */
export const MAX_STACK_BYTES = 256 * 1024

/**
 * How much a script can print, all calls together, in characters. The logs go to the model:
 * past this, there's nothing left in them it could read.
 */
export const MAX_LOG_CHARS = 100_000

/**
 * What the model reads after the last log that fit.
 */
export const LOGS_TRUNCATED = `Logs stop here: a script can print ${MAX_LOG_CHARS} characters at most.`

/**
 * How many calls of a script (on its files, or to jq) are answered at the same time. The others wait.
 */
export const MAX_CONCURRENT_CALLS = 4

/**
 * The `console` methods a script can call. What they receive ends up in the logs, not in our terminal.
 */
export const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const

/**
 * Evaluated in every new VM, before the script: the few built-ins we call ourselves. We're keeping our own
 * references to them, so a script that replaces `JSON.parse` only fools itself. In order:
 * - `JSON.parse` and `JSON.stringify`,
 * - the constructor of async functions, which is how the script is built,
 * - a function that starts another on the next tick, which is how a script gets called without running any of it right away,
 * - a function that tells whether a value is made of bytes,
 * - a function that gives the size of an `ArrayBuffer`, or -1 for anything else.
 */
export const BUILT_INS = `[
  JSON.parse,
  JSON.stringify,
  (async () => {}).constructor,
  (run) => Promise.resolve().then(run),
  ((Bytes, isView) => (value) => isView(value) || value instanceof Bytes)(ArrayBuffer, ArrayBuffer.isView),
  ((Bytes, getSize) => (value) => (value instanceof Bytes ? getSize.call(value) : -1))(
    ArrayBuffer,
    Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength").get,
  ),
]`
