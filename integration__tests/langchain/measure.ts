import { AIMessage, type BaseMessage } from "@langchain/core/messages"

/** What one agent run used, and whether its answer was right. */
export type Measurement = {
  question: string
  shapeMode: boolean
  correct: boolean
  answer: string
  seconds: number
  modelCalls: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

/** Dollars per million tokens. */
type Prices = { input: number; output: number; cacheRead: number; cacheWrite: number }

/** Anthropic's list prices. A cache write costs 1.25 times the input price. */
const PRICES: Record<string, Prices> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
}

export function getPrices(model: string): Prices {
  const prices = PRICES[model]
  if (!prices) {
    throw new Error(`No prices for ${model}: add them to PRICES in integration__tests/langchain/measure.ts.`)
  }
  return prices
}

/** Adds up what every model call of a run reported. `input_tokens` already counts the cached tokens. */
export function measureUsage(
  messages: BaseMessage[],
  prices: Prices,
): Pick<Measurement, "modelCalls" | "inputTokens" | "outputTokens" | "costUsd"> {
  const usage = { modelCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }
  for (const message of messages) {
    if (!AIMessage.isInstance(message) || !message.usage_metadata) {
      continue
    }
    const { input_tokens, output_tokens, input_token_details } = message.usage_metadata
    const cacheRead = input_token_details?.cache_read ?? 0
    const cacheWrite = input_token_details?.cache_creation ?? 0
    const uncached = input_tokens - cacheRead - cacheWrite
    usage.modelCalls += 1
    usage.inputTokens += input_tokens
    usage.outputTokens += output_tokens
    usage.costUsd +=
      (uncached * prices.input +
        cacheRead * prices.cacheRead +
        cacheWrite * prices.cacheWrite +
        output_tokens * prices.output) /
      1_000_000
  }
  return usage
}

/** The value after the last "ANSWER:" of the agent's reply, or nothing when it did not write one. */
export function readAnswer(reply: string): string {
  return (
    reply
      .match(/ANSWER:\s*(.*)\s*$/im)?.[1]
      ?.replaceAll(/[*`]/g, "")
      .trim() ?? ""
  )
}

/** A number must be the same number (thousands separators allowed); a word must be the same word. */
export function isCorrect(answer: string, expected: string | number): boolean {
  if (typeof expected === "number") {
    return answer !== "" && Number(answer.replaceAll(/[,\s_]/g, "")) === expected
  }
  return answer.toLowerCase().replace(/[."']/g, "") === expected.toLowerCase()
}

function sum(rows: Measurement[], pick: (row: Measurement) => number): number {
  return rows.reduce((total, row) => total + pick(row), 0)
}

export type Totals = {
  correct: number
  seconds: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

export function getTotals(rows: Measurement[], shapeMode: boolean): Totals {
  const mine = rows.filter((row) => row.shapeMode === shapeMode)
  return {
    correct: mine.filter((row) => row.correct).length,
    seconds: sum(mine, (row) => row.seconds),
    inputTokens: sum(mine, (row) => row.inputTokens),
    outputTokens: sum(mine, (row) => row.outputTokens),
    costUsd: sum(mine, (row) => row.costUsd),
  }
}

function change(without: number, withShapeMode: number): string {
  return without === 0 ? "n/a" : `${(((withShapeMode - without) / without) * 100).toFixed(0)}%`
}

/** Prints every run, then the two totals side by side. */
export function printReport(model: string, rows: Measurement[]): void {
  console.log(`\nshapemode with a real agent (${model})`)
  console.table(
    rows.map((row) => ({
      question: row.question,
      shapemode: row.shapeMode ? "with" : "without",
      correct: row.correct,
      answer: row.answer,
      seconds: Number(row.seconds.toFixed(1)),
      "model calls": row.modelCalls,
      "input tokens": row.inputTokens,
      "output tokens": row.outputTokens,
      "cost ($)": Number(row.costUsd.toFixed(4)),
    })),
  )
  const without = getTotals(rows, false)
  const withShapeMode = getTotals(rows, true)
  const questionCount = rows.length / 2
  console.table({
    "correct answers": {
      without: `${without.correct}/${questionCount}`,
      with: `${withShapeMode.correct}/${questionCount}`,
      change: "",
    },
    seconds: {
      without: without.seconds.toFixed(1),
      with: withShapeMode.seconds.toFixed(1),
      change: change(without.seconds, withShapeMode.seconds),
    },
    "input tokens": {
      without: without.inputTokens,
      with: withShapeMode.inputTokens,
      change: change(without.inputTokens, withShapeMode.inputTokens),
    },
    "output tokens": {
      without: without.outputTokens,
      with: withShapeMode.outputTokens,
      change: change(without.outputTokens, withShapeMode.outputTokens),
    },
    "cost ($)": {
      without: without.costUsd.toFixed(4),
      with: withShapeMode.costUsd.toFixed(4),
      change: change(without.costUsd, withShapeMode.costUsd),
    },
  })
}
