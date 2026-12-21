import raw from "./benchmark.json"

/**
 * One measure of a case, as the benchmark printed it: without shapemode, with it, and the change between the two.
 */
export type Measure = {
  without: string
  with: string
  change: string
}

/**
 * One case of the benchmark: the same question asked to the same agent, without and with shapemode.
 */
export type BenchmarkCase = {
  case: string
  rightWithout: string
  rightWith: string
  inputTokens: Measure
  outputTokens: Measure
  cost: Measure
  time: Measure
  costChangePercent: number
}

export type ModelId = "claude-opus-5-5" | "claude-sonnet-5-5"

/**
 * The figures of `pnpm benchmark`, as they are in the README of the repository. To update them,
 * run the benchmark again and replace the values in benchmark.json.
 */
export const benchmark: Record<ModelId, BenchmarkCase[]> = raw

export const models: { id: ModelId; name: string }[] = [
  { id: "claude-opus-5-5", name: "Opus 5.5" },
  { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
]

/**
 * "$0.6125" as a number, for the charts.
 */
export function dollars(text: string): number {
  return Number(text.replace("$", ""))
}
