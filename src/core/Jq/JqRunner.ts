import { createRequire } from "node:module"
import { Worker } from "node:worker_threads"
import { Semaphore } from "../Semaphore.js"

/**
 * What jq answers: its output, its error output and its exit code. `null` when jq aborted.
 */
type JqOutcome = { stdout: string; stderr: string; exitCode: number } | null

/**
 * Where jq lives on disk. The worker below starts from a piece of text, not from a file,
 * so it can't find our dependencies on its own: we're telling it where to look.
 */
const JQ_PATH = createRequire(import.meta.url).resolve("jq-wasm")

/**
 * What the worker runs: load jq, apply the filter, send the answer back.
 * jq is compiled to WebAssembly with 256 MiB of memory at most. When a filter needs more, jq aborts:
 * that's the only thing it throws for, and we're answering `null` for it.
 *
 * It's written here as text so that the worker needs no file of its own, whether this code runs
 * from the sources or from the built package.
 */
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads")
require(workerData.jqPath).loadJq().then((jq) => {
  let outcome = null
  try {
    outcome = jq.raw(workerData.json, workerData.filter, ["-c"])
  } catch {}
  parentPort.postMessage(outcome)
})
`

/**
 * How many filters can run at the same time when the caller doesn't say. Each one has its own worker and
 * its own jq, up to 256 MiB: a script that starts a thousand filters at once must not get a thousand of them.
 */
const DEFAULT_MAX_RUNNING = 4

/**
 * How long a filter can run when the caller doesn't say.
 */
const DEFAULT_TIMEOUT_MS = 30000

/**
 * What a filter is rejected with when the script that asked for it is over.
 */
const STOPPED = "The jq filter was stopped: the script is over."

/**
 * Runs jq filters, a few at a time: the others wait for their turn, in the order they came.
 */
export class JqRunner {
  private readonly places: Semaphore

  public constructor(maxRunning: number = DEFAULT_MAX_RUNNING) {
    this.places = new Semaphore(maxRunning)
  }

  /**
   * Runs a jq filter written by the model over JSON text, and resolves to the JSON text of what it produces.
   * This is what `jq(path, filter)` calls in a script: only the filtered data enters the sandbox, which is the point
   * when a result is too large for it.
   *
   * A filter is contained like a script is. jq is a full programming language, a filter can loop forever,
   * so jq never runs on our thread: every filter gets its own worker, and the worker is terminated when
   * the filter is done or when `timeoutMs` has passed, whichever comes first. jq itself is compiled to
   * WebAssembly: it can't read files, environment variables or the network, and its memory stops at 256 MiB.
   * It needs about ten times the size of a result in memory, so a result above roughly 25 MB can't be filtered.
   *
   * It gets the text, not a path: reading the file, and deciding whether the script may read it,
   * is the sandbox's job. Nothing here touches the file system.
   *
   * `signal` is how the caller says the script is over: the filter stops then, running or waiting for its turn.
   *
   * Every rejection carries a message written for the model, so it can fix its filter.
   */
  public async apply(
    json: string,
    filter: string,
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<string> {
    try {
      await this.places.acquire(signal)
    } catch {
      throw new Error(STOPPED)
    }

    // `stderr: true` keeps what jq prints when it aborts out of our own error output.
    const worker = new Worker(WORKER, { eval: true, stderr: true, workerData: { jqPath: JQ_PATH, json, filter } })

    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | undefined
    let outcome: JqOutcome
    try {
      outcome = await new Promise<JqOutcome>((resolve, reject) => {
        worker.once("message", resolve)
        worker.once("error", reject)

        timer = setTimeout(() => reject(new Error(`The jq filter did not finish within ${timeoutMs}ms.`)), timeoutMs)
        stop = (): void => reject(new Error(STOPPED))
        signal?.addEventListener("abort", stop, { once: true })
      })
    } finally {
      // Whatever happened, the worker goes: this is what stops a filter that is still running.
      clearTimeout(timer)
      signal?.removeEventListener("abort", stop as () => void)
      await worker.terminate()
      this.places.release()
    }

    if (outcome === null) {
      throw new Error("The jq filter ran out of memory: jq stops at 256 MiB.")
    }
    if (outcome.exitCode !== 0) {
      throw new Error(`The jq filter failed. ${outcome.stderr}`)
    }

    // A jq filter can produce any number of values, one per line. A script gets one value:
    // we're asking the model to say how it wants them grouped instead of guessing.
    if (outcome.stdout === "" || outcome.stdout.includes("\n")) {
      throw new Error("The jq filter must produce exactly one value. To return several, wrap the filter in [ ].")
    }
    return outcome.stdout
  }
}

/**
 * The runner every script shares unless a `jq` feature is given its own: the limit on running filters
 * is then one for the whole process, which is what keeps its memory in check.
 */
export const sharedJqRunner = new JqRunner()
