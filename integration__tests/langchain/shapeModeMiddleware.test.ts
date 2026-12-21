import { ChatAnthropic } from "@langchain/anthropic"
import { tool } from "@langchain/core/tools"
import { createAgent } from "langchain"
import { afterAll, describe, expect, it } from "vitest"
import { z } from "zod"
import { shapeModeMiddleware } from "../../src/langchain/index.js"
import { getPrices, getTotals, isCorrect, type Measurement, measureUsage, printReport, readAnswer } from "./measure.js"
import { orders, questions } from "./orders.js"

/**
 * A real agent, on a real model, answers the same questions about the same data twice: once as it is,
 * once with the shapemode middleware. Each run is graded and measured (time, tokens, cost), and the
 * figures are printed side by side at the end.
 *
 * It needs ANTHROPIC_API_KEY (in the environment or in `.env`) and it spends real money: about
 * half a dollar on the default model. `SHAPEMODE_TEST_MODEL` picks another model.
 */

try {
  process.loadEnvFile()
} catch {
  /** No `.env` file: the key may be in the environment already. */
}

const MODEL: string = process.env.SHAPEMODE_TEST_MODEL ?? "claude-opus-5-5"
const SYSTEM_PROMPT = [
  "You answer questions about the shop's orders. Get the orders with the list_orders tool.",
  "Be exact: the answer is checked against the data.",
  'End your reply with one last line of the form "ANSWER: <value>", where the value is only the word or the number asked for.',
].join("\n")

const listOrders = tool(async (): Promise<string> => JSON.stringify(orders), {
  name: "list_orders",
  description: "Returns every order of the shop: id, date, status, customer, items and total in cents.",
  schema: z.object({}),
})

const measurements: Measurement[] = []

async function run(question: (typeof questions)[number], shapeMode: boolean): Promise<Measurement> {
  const agent = createAgent({
    model: new ChatAnthropic({ model: MODEL }),
    tools: [listOrders],
    systemPrompt: SYSTEM_PROMPT,
    middleware: shapeMode ? [shapeModeMiddleware()] : [],
  })
  const start = performance.now()
  const { messages } = await agent.invoke({ messages: [{ role: "user", content: question.text }] })
  const seconds = (performance.now() - start) / 1000
  const answer = readAnswer(messages.at(-1)?.text ?? "")
  const measurement = {
    question: question.name,
    shapeMode,
    correct: isCorrect(answer, question.expected),
    answer,
    seconds,
    ...measureUsage(messages, getPrices(MODEL)),
  }
  measurements.push(measurement)
  return measurement
}

describe.skipIf(!process.env.ANTHROPIC_API_KEY)("an agent with and without shapemode", () => {
  afterAll((): void => {
    printReport(MODEL, measurements)
  })

  it.each(questions)("answers the $name question right with shapemode", async (question) => {
    await run(question, false)
    const withShapeMode = await run(question, true)

    expect(withShapeMode.correct, `answered "${withShapeMode.answer}", expected ${question.expected}`).toBe(true)
  })

  it("is at least as right with shapemode, for fewer tokens and less money", () => {
    const without = getTotals(measurements, false)
    const withShapeMode = getTotals(measurements, true)

    expect(measurements).toHaveLength(questions.length * 2)
    expect(withShapeMode.correct).toBeGreaterThanOrEqual(without.correct)
    expect(withShapeMode.inputTokens).toBeLessThan(without.inputTokens)
    expect(withShapeMode.costUsd).toBeLessThan(without.costUsd)
  })
})
