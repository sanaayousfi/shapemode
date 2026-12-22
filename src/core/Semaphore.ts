/**
 * A fixed number of places, for work that must not all happen at once. Whoever finds none waits
 * for one, in the order they came, and gets it when someone leaves.
 */
export class Semaphore {
  private taken = 0
  private readonly waiting: (() => void)[] = []

  public constructor(private readonly places: number) {}

  /**
   * Resolves once a place is ours. With a `signal`, whoever is still waiting when it aborts leaves the line:
   * the promise rejects with the reason of the abort. It also does when the signal has aborted already.
   */
  public async acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (this.taken < this.places) {
      this.taken++
      return
    }
    await new Promise<void>((resolve, reject) => {
      if (signal === undefined) {
        this.waiting.push(resolve)
        return
      }
      const enter = (): void => {
        signal.removeEventListener("abort", leave)
        resolve()
      }
      const leave = (): void => {
        this.waiting.splice(this.waiting.indexOf(enter), 1)
        reject(signal.reason)
      }
      this.waiting.push(enter)
      signal.addEventListener("abort", leave, { once: true })
    })
  }

  /**
   * Gives our place to the next in line, or frees it.
   */
  public release(): void {
    const next = this.waiting.shift()
    next ? next() : this.taken--
  }
}
