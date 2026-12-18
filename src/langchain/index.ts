import { estimateTokens as defaultEstimateTokens } from "../core/estimateTokens.js"
import { InProcessSandbox } from "../core/sandbox.js"
import { type StructuredToolInterface } from "@langchain/core/tools";
import type { ShapeModeOptions } from "../core/types.js";
import { wrapTool } from "./wrapTool.js";
import { InMemoryStore } from "../core/Store.js";

export function applyShapeMode(tools: StructuredToolInterface[], options: Partial<ShapeModeOptions>): StructuredToolInterface[] {
    const {
        estimateTokens = defaultEstimateTokens,
        maxRatio = 0.5,
        sandbox = new InProcessSandbox(),
        store = new InMemoryStore(),
        threshold = 2000
    } = options

    return tools.map((tool) => wrapTool(tool, {
        estimateTokens,
        maxRatio,
        sandbox,
        store,
        threshold
    }))
}