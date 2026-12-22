import { type JqRunner, sharedJqRunner } from "../Jq/JqRunner.js"
import type { Feature, FeatureAnswer, FeatureContext } from "./Feature.js"

/**
 * `jq(path, filter)`: applies a jq filter to a JSON file outside the sandbox, so that only what
 * the filter keeps enters it. The file is read under the same rules as `fs.readFile`: jq only gets the text.
 *
 * Scripts share one runner by default, so the limit on running filters holds for the whole process.
 */
export function jqFeature(runner: JqRunner = sharedJqRunner): Feature {
  return {
    name: "jq",
    usage: "jq(path, filter)",
    parameters: [
      { name: "path", type: "string" },
      { name: "filter", type: "string" },
    ],
    answersJson: true,
    global: true,
    doc:
      "For a very large JSON file, `await jq(path, filter)` applies a jq filter outside the script and returns only what it keeps, parsed, " +
      "e.g. `await jq(path, '[.[] | select(.status == \"open\") | {id, total}]')`. The filter must produce exactly one value.",
    async run([path, filter]: unknown[], { files, signal, timeoutMs }: FeatureContext): FeatureAnswer {
      return runner.apply(await files.readText(path as string), filter as string, timeoutMs, signal)
    },
  }
}
