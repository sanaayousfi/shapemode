/**
 * Basic token counter. This is not a serious implementation but does the job for our use case.
 * Users can provide more accurate counters via options.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3)
}
