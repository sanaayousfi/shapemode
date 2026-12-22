import { InMemoryFileSystem } from "./FileSystem/InMemoryFileSystem.js"
import { DEFAULT_RUN_SCRIPT_TOOL_NAME } from "./runScriptToolDefinition.js"
import { QuickJSSandbox } from "./Sandbox/QuickJS/QuickJSSandbox.js"
import { estimateTokens as defaultEstimateTokens } from "./tokens.js"
import type { ResolvedOptions, ShapeModeOptions } from "./types.js"

/**
 * Fills in everything the user didn't provide, so the rest of the code never has to deal with missing options.
 */
export function resolveOptions(options: ShapeModeOptions = {}): ResolvedOptions {
  const {
    estimateTokens = defaultEstimateTokens, // defaultEstimateTokens is just dividing length by 3 it's good enough.
    features = [],
    maxRatio = 0.5,
    storeImages = true,
    threshold = 5000,
    toolName = DEFAULT_RUN_SCRIPT_TOOL_NAME,
  } = options

  const { fileSystem = new InMemoryFileSystem(), sandbox = new QuickJSSandbox() } = options

  return {
    estimateTokens,
    features,
    maxRatio,
    sandbox,
    fileSystem,
    storeImages,
    threshold,
    toolName,
  }
}
