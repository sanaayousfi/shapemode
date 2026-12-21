import { InMemoryStore } from "./InMemoryStore.js"
import { InProcessSandbox } from "./InProcessSandbox.js"
import { DEFAULT_RUN_SCRIPT_TOOL_NAME } from "./runScriptToolDefinition.js"
import type { SandboxLimits, ShapeModeOptions } from "./types.js"
import { estimateTokens as defaultEstimateTokens } from "./utils.js"

/**
 * Fills in everything the user didn't provide, so the rest of the code never has to deal with missing options.
 */
export function resolveOptions(options?: Partial<ShapeModeOptions>): ShapeModeOptions {
  const {
    estimateTokens = defaultEstimateTokens, // defaultEstimateTokens is just dividing length by 3 it's good enough.
    maxRatio = 0.5,
    sandbox = new InProcessSandbox(),
    store = new InMemoryStore(),
    threshold = 2000,
    toolName = DEFAULT_RUN_SCRIPT_TOOL_NAME,
  } = options ?? {}

  /**
   * Limits are merged one by one. If the user only gives a memory cap,
   * we still want our default timeout to apply.
   */
  const sandboxLimits: SandboxLimits = {
    timeoutMs: options?.sandboxLimits?.timeoutMs ?? 30000,
    memoryBytes: options?.sandboxLimits?.memoryBytes,
  }

  return {
    estimateTokens,
    maxRatio,
    sandbox,
    store,
    threshold,
    sandboxLimits,
    toolName,
  }
}
