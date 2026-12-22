import type { FeatureSet } from "../../Features/FeatureSet.js"
import { type SandboxFailures, sandboxFailures } from "../failures.js"
import { resolveSandboxLimits } from "../limits.js"
import type { Sandbox } from "../Sandbox.js"
import type { SandboxInput, SandboxLimits, SandboxResult } from "../types.js"
import { QuickJSRun } from "./QuickJSRun.js"

/**
 * Runs scripts in QuickJS, a small JavaScript engine compiled to WebAssembly. This is the default sandbox.
 *
 * A script only sees the JavaScript language, `console`, `fs` and `jq`. That `fs` is not Node's: it has a few
 * asynchronous calls, all answered outside the VM. A script has no `process`, no network, no timers,
 * and its memory is a block of bytes separate from ours.
 * Every run gets a brand new VM, thrown away afterwards: nothing is shared between two scripts.
 *
 * The memory cap is on the VM as a whole. Running out of memory ends the script, it can't be caught either.
 * The cap is rounded up to 16 MiB, the size of an empty VM, and it never exceeds 512 MiB, which is
 * also what applies when there's no cap. Growing happens in steps, so a script can be stopped a little before the cap.
 */
export class QuickJSSandbox implements Sandbox {
  private readonly timeoutMs: number
  private readonly memoryBytes: number
  private readonly failures: SandboxFailures

  public constructor(limits?: SandboxLimits) {
    const { timeoutMs, memoryBytes } = resolveSandboxLimits(limits)
    this.timeoutMs = timeoutMs
    this.memoryBytes = memoryBytes
    this.failures = sandboxFailures(timeoutMs)
  }

  public async run(input: SandboxInput, features: FeatureSet): Promise<SandboxResult> {
    const { timeoutMs, memoryBytes, failures } = this
    const run = await QuickJSRun.create({ features, timeoutMs, memoryBytes, failures })
    return run.execute(input.code)
  }
}
