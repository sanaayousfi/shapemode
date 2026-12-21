import { InMemoryFileSystem } from "../src/core/FileSystem/InMemoryFileSystem.js"
import type { FileSystem } from "../src/core/FileSystem/types.js"
import { Sandbox } from "../src/core/Sandbox/Sandbox.js"
import type { SandboxInput, SandboxResult } from "../src/core/Sandbox/types.js"

/** 500 invoice rows: about 23k characters of JSON, well above the default threshold. */
export const largeRows: string = JSON.stringify(
  Array.from({ length: 500 }, (_, i) => ({ id: `inv_${i}`, status: i % 2 ? "open" : "closed", amount: i })),
)

/** 500 customers: a second large result, to combine with `largeRows` in one script. */
export const largeCustomers: string = JSON.stringify(
  Array.from({ length: 500 }, (_, i) => ({ customerId: `cus_${i}`, country: i % 2 ? "FR" : "MA" })),
)

/** Large JSON whose schema is bigger than the data: every key is different. */
export const largeUniqueKeys: string = JSON.stringify(
  Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`key_${i}`, i])),
)

/** Large text that is not JSON. */
export const largeText: string = "The quick brown fox jumps over the lazy dog. ".repeat(400)

/** A file system that exposes what was written, so tests can inspect it. */
export class RecordingFileSystem extends InMemoryFileSystem {
  public readonly data: Map<string, string | Uint8Array> = new Map<string, string | Uint8Array>()

  public override async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    this.data.set(path, content)
    await super.writeFile(path, content)
  }

  public override async unlink(path: string): Promise<void> {
    this.data.delete(path)
    await super.unlink(path)
  }
}

/** The text of a file, for the tests that look at what a file system holds. */
export async function readText(fileSystem: FileSystem, path: string): Promise<string> {
  return new TextDecoder().decode(await fileSystem.readFile(path))
}

/** What a test script receives: a way to read a stored result by its id, parsed. */
export type FakeScript = (getData: (id: string) => Promise<unknown>) => Promise<unknown>

/**
 * Stands in for the real sandbox. The "script" is a test function, not the `code` text, but it
 * reads data the same way a real one does: through `callFeature`, from the results directory of the
 * file system it was built on. A script that throws becomes a runtime failure, like in a real sandbox.
 * Every input is recorded.
 */
export class FakeSandbox extends Sandbox {
  public readonly calls: SandboxInput[] = []

  public constructor(
    fileSystem: FileSystem,
    private readonly script: FakeScript = async (): Promise<unknown> => 42,
  ) {
    super(fileSystem)
  }

  public async run(input: SandboxInput): Promise<SandboxResult> {
    this.calls.push(input)
    try {
      const value = await this.script(async (id) =>
        JSON.parse((await this.callFeature("readFile", [`${this.fileSystem.resultsDir}/${id}`, "utf8"])) as string),
      )
      return { ok: true, result: JSON.stringify(value), logs: [] }
    } catch (error) {
      return { ok: false, error: { kind: "runtime", message: (error as Error).message }, logs: [] }
    }
  }
}

/** A sandbox that always returns the same result, for testing how results are reported. */
export class FixedSandbox extends Sandbox {
  public constructor(private readonly result: SandboxResult) {
    super(new InMemoryFileSystem())
  }

  public async run(): Promise<SandboxResult> {
    return this.result
  }
}
