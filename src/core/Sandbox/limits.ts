import type { SandboxLimits } from "./types.js"

/**
 * How long a script can run when no limit is given.
 */
const DEFAULT_TIMEOUT_MS = 30000

/**
 * The limits of a script, with the default of each one that was not given:
 * 30 seconds, and no memory cap of its own.
 */
export function resolveSandboxLimits(limits?: SandboxLimits): Required<SandboxLimits> {
  const { memoryBytes = Number.POSITIVE_INFINITY, timeoutMs = DEFAULT_TIMEOUT_MS } = limits ?? {}
  return { memoryBytes, timeoutMs }
}
