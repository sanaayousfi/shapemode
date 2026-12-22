/**
 * The data the agent works on: a fixed list of orders, the same on every run, and questions whose
 * right answers are computed here from that list, so a run can be graded without a person.
 */

export type Order = {
  id: string
  createdAt: string
  status: string
  customer: { name: string; country: string }
  items: { sku: string; quantity: number; unitPriceCents: number }[]
  totalCents: number
}

export type Question = {
  name: string
  text: string
  /** What the last line of the agent's answer must say. */
  expected: string | number
}

const STATUSES = ["pending", "shipped", "delivered", "cancelled"]
const COUNTRIES = ["France", "Germany", "Spain", "Italy", "Morocco", "Canada"]
const FIRST_NAMES = ["Lina", "Omar", "Chloe", "Mateo", "Ines", "Jonas", "Salma", "Hugo"]
const LAST_NAMES = ["Benali", "Schmidt", "Garcia", "Rossi", "Tremblay", "Dubois", "Alaoui", "Keller"]

/** A small seeded generator (mulberry32): the same numbers on every run, on every machine. */
export function createRandom(seed: number): () => number {
  let state = seed
  return (): number => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

export function createOrders(count: number): Order[] {
  const random = createRandom(20261221)
  const pick = (values: string[]): string => values[Math.floor(random() * values.length)] as string
  return Array.from({ length: count }, (_, index): Order => {
    const items = Array.from({ length: 1 + Math.floor(random() * 3) }, () => ({
      sku: `SKU-${String(100 + Math.floor(random() * 900))}`,
      quantity: 1 + Math.floor(random() * 5),
      unitPriceCents: 500 + Math.floor(random() * 20000),
    }))
    return {
      id: `ORD-${String(index + 1).padStart(4, "0")}`,
      createdAt: new Date(Date.UTC(2026, 0, 1 + Math.floor(random() * 300))).toISOString().slice(0, 10),
      status: pick(STATUSES),
      customer: { name: `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`, country: pick(COUNTRIES) },
      items,
      totalCents: items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0),
    }
  })
}

/**
 * The same orders as two systems would export them: the status is written in several ways, and a
 * third of the orders give their total as a string in euros instead of a number of cents.
 */
export function createMessyOrders(count: number): unknown[] {
  const random = createRandom(7)
  const spellings = [(status: string): string => status, (status: string): string => status.toUpperCase()]
  spellings.push((status: string): string => ` ${status[0]?.toUpperCase()}${status.slice(1)}`)
  return createOrders(count).map(({ totalCents, status, ...order }) => {
    const spell = spellings[Math.floor(random() * spellings.length)] as (status: string) => string
    const total = random() < 0.33 ? { total: (totalCents / 100).toFixed(2) } : { totalCents }
    return { ...order, status: spell(status), ...total }
  })
}

/** One question of each kind: find one row, count rows, add a column up. */
export function lookupQuestion(rows: Order[]): Question {
  const order = rows[Math.floor(rows.length * 0.72)] as Order
  return { name: "lookup", text: `What is the status of order ${order.id}?`, expected: order.status }
}

export function countQuestion(rows: Order[]): Question {
  const matches = rows.filter((order) => order.status === "cancelled" && order.customer.country === "Germany")
  return { name: "count", text: "How many cancelled orders have a customer in Germany?", expected: matches.length }
}

export function sumQuestion(rows: Order[]): Question {
  const delivered = rows.filter((order) => order.status === "delivered")
  return {
    name: "sum",
    text: "What is the sum of the totals of all delivered orders? Answer in cents, as a whole number.",
    expected: delivered.reduce((sum, order) => sum + order.totalCents, 0),
  }
}

export const orders: Order[] = createOrders(300)

export const questions: Question[] = [lookupQuestion(orders), countQuestion(orders), sumQuestion(orders)]
