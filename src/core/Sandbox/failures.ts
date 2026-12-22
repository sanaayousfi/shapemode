import type { SandboxError } from "./types.js"

/**
 * The failures every sandbox words the same way.
 */
export type SandboxFailures = {
  timedOut: SandboxError
  outOfMemory: SandboxError
  notSerializable: SandboxError
  binary: SandboxError
  neverSettles: SandboxError
}

/**
 * The failures a sandbox reports the same way, whatever runs the script: the model reads
 * these messages, so they don't depend on the engine.
 */
export function sandboxFailures(timeoutMs: number): SandboxFailures {
  return {
    timedOut: { kind: "timeout", message: `The script did not finish within ${timeoutMs}ms.` },
    outOfMemory: { kind: "memory", message: "The script ran out of memory." },
    notSerializable: { kind: "not_serializable", message: "The returned value can't be written as JSON." },
    binary: { kind: "not_serializable", message: "Binary data can't be returned: return text or a JSON value." },
    neverSettles: { kind: "runtime", message: "The script awaits a promise that never settles." },
  }
}
