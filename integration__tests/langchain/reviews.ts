import { createRandom, type Question } from "./orders.js"

/**
 * Product reviews with no rating: whether a review is negative can only be known by reading it.
 * Each review is written from sentences that are clearly happy or clearly unhappy, so the right
 * count is known here without a person.
 */

export type Review = { id: string; product: string; country: string; date: string; text: string }

const PRODUCTS = [
  "Aero Kettle",
  "Luma Lamp",
  "Trail Bottle",
  "Nimbus Pillow",
  "Echo Speaker",
  "Terra Mug",
  "Polar Fan",
  "Orbit Clock",
  "Cedar Tray",
  "Vista Frame",
]
const COUNTRIES = ["France", "Germany", "Spain", "Italy", "Morocco", "Canada"]
const OPENERS = [
  "I ordered this for my sister's birthday.",
  "Bought it in the spring sale.",
  "This was a replacement for an older one I had.",
  "My partner picked this one from the catalogue.",
  "I had been looking at it for a few months before ordering.",
  "We got two of these for the office.",
]
const CLOSERS = [
  "Delivery took four days.",
  "It came in a plain brown box.",
  "I chose the grey one.",
  "The manual is in three languages.",
  "It was shipped from the Lyon warehouse.",
  "I paid with a gift card.",
]
const HAPPY = [
  "It does exactly what I hoped and I reach for it every single day.",
  "Honestly one of the best things I have bought this year.",
  "The build feels solid and it looks even nicer than in the pictures.",
  "My whole family ended up wanting one after trying mine.",
  "It has made my mornings easier and I would buy it again without thinking.",
  "Setup took a minute and it has run flawlessly since.",
  "For the price I expected much less, so this was a lovely surprise.",
  "Three months in and it still feels brand new.",
  "I recommended it to two colleagues already and both thanked me.",
  "Everything about it shows care, down to the small details.",
]
const UNHAPPY = [
  "It gave up after nine days and I am still waiting to get my money back.",
  "The finish started peeling within a week, which is not acceptable.",
  "Nothing like the pictures, and it feels flimsy in the hand.",
  "I regret this purchase and would steer anyone away from it.",
  "It arrived with a crack and support never answered my two emails.",
  "It rattles, it wobbles, and it has gone back in its box for good.",
  "For this price I expected something that at least lasts a month.",
  "What a letdown: it failed the very first time we relied on it.",
  "I have asked for a refund, because it simply does not do its job.",
  "Save yourself the trouble, this one ended up in the bin.",
]

/** The reviews, and next to them (never given to the agent) which ones are negative. */
export function createReviews(count: number): { reviews: Review[]; negativeIds: Set<string> } {
  const random = createRandom(4242)
  const pick = (values: string[]): string => values[Math.floor(random() * values.length)] as string
  const negativeIds = new Set<string>()
  const reviews = Array.from({ length: count }, (_, index): Review => {
    const id = `REV-${String(index + 1).padStart(4, "0")}`
    const negative = random() < 0.4
    if (negative) {
      negativeIds.add(id)
    }
    return {
      id,
      product: pick(PRODUCTS),
      country: pick(COUNTRIES),
      date: new Date(Date.UTC(2026, 0, 1 + Math.floor(random() * 300))).toISOString().slice(0, 10),
      text: `${pick(OPENERS)} ${pick(negative ? UNHAPPY : HAPPY)} ${pick(CLOSERS)}`,
    }
  })
  return { reviews, negativeIds }
}

/** Every review has to be read. */
export function judgeQuestion({ reviews, negativeIds }: ReturnType<typeof createReviews>): Question {
  return {
    name: "judge",
    text: "How many of the reviews are negative? Read what each review says: there is no rating.",
    expected: reviews.filter((review) => negativeIds.has(review.id)).length,
  }
}

/** Only one product's reviews have to be read: the rest can be filtered out first. */
export function filterThenJudgeQuestion({ reviews, negativeIds }: ReturnType<typeof createReviews>): Question {
  const product = PRODUCTS[0] as string
  return {
    name: "filter then judge",
    text: `How many of the reviews of the product "${product}" are negative? Read what each review says: there is no rating.`,
    expected: reviews.filter((review) => review.product === product && negativeIds.has(review.id)).length,
  }
}
