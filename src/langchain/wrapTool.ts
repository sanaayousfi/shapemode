// src/langchain/wrap-tool.ts
import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { toRefOrValue } from "../core/toRefOrValue.js";
import type { ShapeModeOptions } from "../core/types.js";
import { getId, stringify } from "../core/utils.js";

export function wrapTool(
  original: StructuredToolInterface,
  options: ShapeModeOptions,
): StructuredToolInterface {
  const { store } = options

  return tool(
    async (input, config) => {
      const { toolCall: _toolCall, ...innerConfig } = config ?? {};
      const result: unknown = await original.invoke(input, innerConfig);

      const data = stringify(result);

      const outcome = await toRefOrValue(data, {
        ...options,
      });

      if (outcome.type === "schema") {
        const id = getId()
        store.set(id, stringify(outcome.schema))
        return stringify({ schema: outcome.schema, id })
      }
      return outcome.value
    },
    {
      name: original.name,
      description: original.description,
      schema: original.schema,
    },
  );
}