import { InMemoryFileSystem } from "./FileSystem/InMemoryFileSystem.js"
import { DEFAULT_RUN_SCRIPT_TOOL_NAME } from "./runScriptToolDefinition.js"
import { QuickJSSandbox } from "./Sandbox/QuickJS/QuickJSSandbox.js"
import type { ShapeModeOptions } from "./types.js"
import { estimateTokens as defaultEstimateTokens } from "./utils.js"

/**
 * Fills in everything the user didn't provide, so the rest of the code never has to deal with missing options.
 */
export function resolveOptions(options?: Partial<ShapeModeOptions>): ShapeModeOptions {
  const {
    estimateTokens = defaultEstimateTokens, // defaultEstimateTokens is just dividing length by 3 it's good enough.
    maxRatio = 0.5,
    fileSystem = new InMemoryFileSystem(),
    sandbox = new QuickJSSandbox(fileSystem),
    storeImages = true,
    threshold = 5000,
    toolName = DEFAULT_RUN_SCRIPT_TOOL_NAME,
  } = options ?? {}

  return {
    estimateTokens,
    maxRatio,
    sandbox,
    fileSystem,
    storeImages,
    threshold,
    toolName,
  }
}
