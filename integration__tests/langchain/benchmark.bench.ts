import { ChatAnthropic } from "@langchain/anthropic"
import type { BaseMessage } from "@langchain/core/messages"
import { type StructuredToolInterface, tool } from "@langchain/core/tools"
import { anthropicPromptCachingMiddleware, createAgent } from "langchain"
import { afterAll, describe, expect, it } from "vitest"
import { z } from "zod"
import { shapeModeMiddleware } from "../../src/langchain/index.js"
import { getPrices, isCorrect, measureUsage, readAnswer } from "./measure.js"
import {
  countQuestion,
  createMessyOrders,
  createOrders,
  lookupQuestion,
  type Order,
  type Question,
  sumQuestion,
} from "./orders.js"
import { createReviews, filterThenJudgeQuestion, judgeQuestion } from "./reviews.js"

/**
 * A wider measure than the integration test, made to show where shapemode loses as well as where it
 * wins: small results, data that has to be read, data that is not uniform, a long conversation with
 * prompt caching on. Nothing here asserts that shapemode wins: every case is run once with and once
 * without, on each model, and the figures are printed as Markdown tables.
 *
 * Run it with `pnpm benchmark`. It needs ANTHROPIC_API_KEY and costs a few dollars.
 * `SHAPEMODE_BENCHMARK_MODELS` picks the models (comma-separated).
 */

try {
  process.loadEnvFile()
} catch {
  /** No `.env` file: the key may be in the environment already. */
}

type Case = {
  name: string
  tools: StructuredToolInterface[]
  /** One question, or several asked one after the other in the same conversation. */
  questions: Question[]
  /** Turns Anthropic prompt caching on, for both agents. */
  caching?: boolean
}

type Run = {
  name: string
  model: string
  shapeMode: boolean
  right: number
  asked: number
  answers: string[]
  seconds: number
  modelCalls: number
  inputTokens: number
  outputTokens: number
  costUsd: number
  error?: string
}

const MODELS: string[] = (process.env.SHAPEMODE_BENCHMARK_MODELS ?? "claude-opus-5-5,claude-sonnet-5-5").split(",")
/** Lower than the default, so that the 30-order cases still show what happens just above a threshold. */
const THRESHOLD: number = 2000
const SYSTEM_PROMPT: string = [
  "You answer questions about the shop's data. Get the data with the tools you have.",
  "Be exact: the answer is checked against the data.",
  'End your reply with one last line of the form "ANSWER: <value>", where the value is only the word or the number asked for.',
].join("\n")

function listTool(name: string, description: string, rows: unknown[]): StructuredToolInterface {
  return tool(async (): Promise<string> => JSON.stringify(rows), { name, description, schema: z.object({}) })
}

function listOrdersTool(rows: unknown[]): StructuredToolInterface {
  return listTool(
    "list_orders",
    "Returns every order of the shop: id, date, status, customer, items and total. The orders come from two systems.",
    rows,
  )
}

function listReviewsTool(rows: unknown[]): StructuredToolInterface {
  return listTool("list_reviews", "Returns every product review: id, product, country, date and text.", rows)
}

function getOrderTool(rows: Order[]): StructuredToolInterface {
  return tool(
    async ({ id }: { id: string }): Promise<string> =>
      JSON.stringify(rows.find((order) => order.id === id) ?? { error: `No order ${id}` }),
    { name: "get_order", description: "Returns one order by its id.", schema: z.object({ id: z.string() }) },
  )
}

const few = createOrders(30)
const some = createOrders(300)
const many = createOrders(1000)
const allReviews = createReviews(80)
const manyReviews = createReviews(400)

const CASES: Case[] = [
  { name: "Look one order up, 30 orders", tools: [listOrdersTool(few)], questions: [lookupQuestion(few)] },
  { name: "Add a column up, 30 orders", tools: [listOrdersTool(few)], questions: [sumQuestion(few)] },
  { name: "Look one order up, 300 orders", tools: [listOrdersTool(some)], questions: [lookupQuestion(some)] },
  { name: "Count rows, 300 orders", tools: [listOrdersTool(some)], questions: [countQuestion(some)] },
  { name: "Add a column up, 300 orders", tools: [listOrdersTool(some)], questions: [sumQuestion(some)] },
  { name: "Add a column up, 1,000 orders", tools: [listOrdersTool(many)], questions: [sumQuestion(many)] },
  { name: "A tool with a small result", tools: [getOrderTool(some)], questions: [lookupQuestion(some)] },
  {
    name: "Add a column up, 300 orders that are not uniform",
    tools: [listOrdersTool(createMessyOrders(300))],
    questions: [sumQuestion(some)],
  },
  {
    name: "Judge every review, 80 reviews",
    tools: [listReviewsTool(allReviews.reviews)],
    questions: [judgeQuestion(allReviews)],
  },
  {
    name: "Filter, then judge, 400 reviews",
    tools: [listReviewsTool(manyReviews.reviews)],
    questions: [filterThenJudgeQuestion(manyReviews)],
  },
  {
    name: "Three questions in one conversation, 300 orders, caching on",
    tools: [listOrdersTool(some)],
    questions: [lookupQuestion(some), countQuestion(some), sumQuestion(some)],
    caching: true,
  },
]

const runs: Run[] = []

/** Asks the case's questions in one conversation. An error ends the run and is kept with it. */
async function run(model: string, benchmarkCase: Case, shapeMode: boolean): Promise<Run> {
  const agent = createAgent({
    model: new ChatAnthropic({ model }),
    tools: benchmarkCase.tools,
    systemPrompt: SYSTEM_PROMPT,
    middleware: [
      ...(shapeMode ? [shapeModeMiddleware({ threshold: THRESHOLD })] : []),
      ...(benchmarkCase.caching ? [anthropicPromptCachingMiddleware({ minMessagesToCache: 1 })] : []),
    ],
  })
  const answers: string[] = []
  let messages: BaseMessage[] = []
  let error: string | undefined
  const start = performance.now()
  try {
    for (const question of benchmarkCase.questions) {
      const result = await agent.invoke({ messages: [...messages, { role: "user", content: question.text }] })
      messages = result.messages
      answers.push(readAnswer(messages.at(-1)?.text ?? ""))
    }
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message.slice(0, 200) : String(thrown)
  }
  const result: Run = {
    name: benchmarkCase.name,
    model,
    shapeMode,
    right: benchmarkCase.questions.filter((question, index) => isCorrect(answers[index] ?? "", question.expected))
      .length,
    asked: benchmarkCase.questions.length,
    answers,
    seconds: (performance.now() - start) / 1000,
    ...measureUsage(messages, getPrices(model)),
    ...(error ? { error } : {}),
  }
  runs.push(result)
  return result
}

function change(without: number, withShapeMode: number): string {
  const percent = ((withShapeMode - without) / without) * 100
  return without === 0 ? "n/a" : `${percent > 0 ? "+" : ""}${percent.toFixed(0)}%`
}

function printReport(model: string): void {
  const lines = [
    `\n### ${model}\n`,
    "| Case | Right, without | Right, with | Input tokens | Output tokens | Cost | Time |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ]
  for (const { name } of CASES) {
    const without = runs.find((row) => row.model === model && row.name === name && !row.shapeMode)
    const withShapeMode = runs.find((row) => row.model === model && row.name === name && row.shapeMode)
    if (!without || !withShapeMode) {
      continue
    }
    const pair = (pick: (row: Run) => number, show: (value: number) => string): string =>
      `${show(pick(without))} → ${show(pick(withShapeMode))} (${change(pick(without), pick(withShapeMode))})`
    lines.push(
      `| ${[
        name,
        `${without.right}/${without.asked}${without.error ? " (error)" : ""}`,
        `${withShapeMode.right}/${withShapeMode.asked}${withShapeMode.error ? " (error)" : ""}`,
        pair(
          (row) => row.inputTokens,
          (value) => value.toLocaleString("en-US"),
        ),
        pair(
          (row) => row.outputTokens,
          (value) => value.toLocaleString("en-US"),
        ),
        pair(
          (row) => row.costUsd,
          (value) => `$${value.toFixed(4)}`,
        ),
        pair(
          (row) => row.seconds,
          (value) => `${value.toFixed(1)} s`,
        ),
      ].join(" | ")} |`,
    )
  }
  console.log(lines.join("\n"))
  for (const row of runs.filter(
    (candidate) => candidate.model === model && (candidate.error || candidate.right < candidate.asked),
  )) {
    const expected = CASES.find(({ name }) => name === row.name)?.questions.map((question) => question.expected)
    console.log(
      `- ${row.name}, ${row.shapeMode ? "with" : "without"}: answered ${JSON.stringify(row.answers)}, expected ${JSON.stringify(expected)}${row.error ? `, error: ${row.error}` : ""}`,
    )
  }
}

describe.skipIf(!process.env.ANTHROPIC_API_KEY).each(MODELS)("benchmark on %s", (model) => {
  afterAll((): void => {
    printReport(model)
  })

  it.each(CASES)("$name", async (benchmarkCase) => {
    const without = await run(model, benchmarkCase, false)
    const withShapeMode = await run(model, benchmarkCase, true)

    expect(without.modelCalls + withShapeMode.modelCalls).toBeGreaterThan(0)
  })
})
