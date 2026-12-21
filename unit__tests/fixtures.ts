import type { Store } from "../src/core/InMemoryStore.js"
import type { Sandbox, SandboxInput, SandboxResult } from "../src/core/types.js"

/** 500 invoice rows: about 23k characters of JSON, well above the default threshold. */
export const largeRows: string = JSON.stringify(
  Array.from({ length: 500 }, (_, i) => ({ id: `inv_${i}`, status: i % 2 ? "open" : "closed", amount: i })),
)

/** 300 customers: a second large result, to combine with `largeRows` in one script. */
export const largeCustomers: string = JSON.stringify(
  Array.from({ length: 300 }, (_, i) => ({ customerId: `cus_${i}`, country: i % 2 ? "FR" : "MA" })),
)

/** Large JSON whose schema is bigger than the data: every key is different. */
export const largeUniqueKeys: string = JSON.stringify(
  Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`key_${i}`, i])),
)

/** Large text that is not JSON. */
export const largeText: string = "The quick brown fox jumps over the lazy dog. ".repeat(400)

/** A store that exposes what was written, so tests can inspect it. */
export class RecordingStore implements Store {
  public readonly data: Map<string, string> = new Map<string, string>()

  public async set(key: string, value: string): Promise<void> {
    this.data.set(key, value)
  }

  public async get(key: string): Promise<string | undefined> {
    return this.data.get(key)
  }
}

/** What a test script receives: the same `get_data` a real script would call. */
export type FakeScript = (getData: (id: string) => Promise<unknown>) => Promise<unknown>

/**
 * Stands in for the real sandbox. The "script" is a test function, not the `code` text, but it
 * reads data the same way: through `get_data`, which parses what `getData` returns. A script that
 * throws becomes a runtime failure, like in a real sandbox. Every input is recorded.
 */
export class FakeSandbox implements Sandbox {
  public readonly calls: SandboxInput[] = []

  public constructor(private readonly script: FakeScript = async (): Promise<unknown> => 42) {}

  public async run(input: SandboxInput): Promise<SandboxResult> {
    this.calls.push(input)
    try {
      const value = await this.script(async (id) => JSON.parse(await input.getData(id)))
      return { ok: true, json: JSON.stringify(value), logs: [] }
    } catch (error) {
      return { ok: false, error: { kind: "runtime", message: (error as Error).message }, logs: [] }
    }
  }
}

/** A sandbox that always returns the same result, for testing how results are reported. */
export class FixedSandbox implements Sandbox {
  public constructor(private readonly result: SandboxResult) {}

  public async run(): Promise<SandboxResult> {
    return this.result
  }
}
