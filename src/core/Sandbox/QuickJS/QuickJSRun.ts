import releaseSyncVariant from "@jitl/quickjs-wasmfile-release-sync"
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSSyncVariant,
} from "quickjs-emscripten-core"
import { toMessage } from "../../errors.js"
import type { Feature } from "../../Features/Feature.js"
import type { FeatureSet } from "../../Features/FeatureSet.js"
import { FILE_SYSTEM_SHIM } from "../../Features/fileSystemShim.js"
import { Semaphore } from "../../Semaphore.js"
import type { SandboxFailures } from "../failures.js"
import type { SandboxError, SandboxResult } from "../types.js"
import { BUILT_INS, CONSOLE_METHODS, MAX_CONCURRENT_CALLS, MAX_STACK_BYTES } from "./constants.js"
import { LogCollector } from "./LogCollector.js"
import { MemoryMeter } from "./MemoryMeter.js"
import { toScriptError } from "./scriptError.js"

/**
 * The package's types describe it as a CommonJS module, where the variant would be under `.default`.
 * We're loading it as an ES module, where it's the default export itself.
 */
const variant = releaseSyncVariant as unknown as QuickJSSyncVariant

/**
 * What a run needs from the sandbox that starts it.
 */
type Settings = {
  features: FeatureSet
  timeoutMs: number
  memoryBytes: number
  failures: SandboxFailures
}

/**
 * The built-ins of the VM we call ourselves, in the order `BUILT_INS` gives them.
 */
const BUILT_IN_NAMES = ["parse", "stringify", "AsyncFunction", "start", "isBinary", "getBufferSize"] as const
type BuiltIns = Record<(typeof BUILT_IN_NAMES)[number], QuickJSHandle>

/**
 * What a script's argument becomes on our side.
 */
type HostValue = string | number | Uint8Array | undefined

/**
 * One script, in a VM of its own. `create` builds the VM and gives the script its `console`, its `fs`
 * and its `jq`; `execute` runs the script and resolves to its result. A run is used once.
 *
 * A script runs in turns: it runs until it finishes or has to wait for one of its calls, we answer
 * the call outside the VM, and it runs again. `resume` is one turn.
 */
export class QuickJSRun {
  private readonly vm: QuickJSContext
  private readonly runtime: QuickJSRuntime
  private readonly meter: MemoryMeter
  private readonly builtIns: BuiltIns
  private readonly settings: Settings
  private readonly deadline: number

  private readonly logs = new LogCollector()

  /**
   * Only a few calls are answered at the same time. An answer waits in our memory until the script
   * gets it: a script that starts a thousand reads at once would otherwise have us hold a thousand files.
   */
  private readonly calls = new Semaphore(MAX_CONCURRENT_CALLS)
  private unanswered = 0

  /**
   * Stops what the script left running outside the VM (a jq filter) when the run is over.
   */
  private readonly over = new AbortController()

  /**
   * Why the script has to stop, if it has to. Once there's a reason, it stays.
   */
  private stopped: SandboxError | undefined

  /**
   * The result of the run, given once. After that, the VM is not touched again.
   */
  private finished = false
  private readonly result: Promise<SandboxResult>
  private giveResult!: (result: SandboxResult) => void

  /**
   * The script and the promise it returned, once `execute` has started it.
   */
  private code = ""
  private promise!: QuickJSHandle

  private constructor(
    vm: QuickJSContext,
    runtime: QuickJSRuntime,
    meter: MemoryMeter,
    settings: Settings,
    deadline: number,
  ) {
    this.vm = vm
    this.runtime = runtime
    this.meter = meter
    this.settings = settings
    this.deadline = deadline
    this.result = new Promise((resolve) => {
      this.giveResult = resolve
    })

    const builtIns = vm.unwrapResult(vm.evalCode(BUILT_INS))
    this.builtIns = Object.fromEntries(
      BUILT_IN_NAMES.map((name, index) => [name, vm.getProp(builtIns, index)]),
    ) as BuiltIns
  }

  /**
   * A new VM, ready for a script. The time a script has is counted from here.
   */
  public static async create(settings: Settings): Promise<QuickJSRun> {
    const deadline = Date.now() + settings.timeoutMs
    const meter = new MemoryMeter(settings.memoryBytes)
    const quickJs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: meter.memory }))
    const runtime = quickJs.newRuntime()

    // Without a limit of its own, QuickJS lets a runaway recursion overflow the WebAssembly stack:
    // that's an error on our side of the fence, not one the script gets.
    runtime.setMaxStackSize(MAX_STACK_BYTES)

    const run = new QuickJSRun(runtime.newContext(), runtime, meter, settings, deadline)
    run.giveConsole()
    run.giveFeatures()
    return run
  }

  /**
   * Runs the script, and resolves to what it returned or to why it failed.
   */
  public async execute(code: string): Promise<SandboxResult> {
    const { vm, builtIns, settings } = this

    // Building the function is where a syntax error shows up, before anything runs.
    const script = this.meter.unmetered(() => vm.callFunction(builtIns.AsyncFunction, vm.undefined, vm.newString(code)))
    if (script.error) {
      return { ok: false, error: toScriptError("syntax", vm.dump(script.error), code), logs: this.logs.logs }
    }
    this.code = code
    this.promise = vm.unwrapResult(vm.callFunction(builtIns.start, vm.undefined, script.value))

    // Everything is in place, the limits apply from now on. QuickJS calls the interrupt handler every
    // few thousand operations: answering true stops the script on the spot, with an error it can't catch.
    // The handler only stops a script that is running. The timer is for the one that is waiting
    // for an answer that doesn't come.
    this.runtime.setInterruptHandler(() => this.mustStop() !== undefined)
    const timer = setTimeout(() => this.fail(settings.failures.timedOut), settings.timeoutMs)
    this.resume()
    try {
      return await this.result
    } finally {
      clearTimeout(timer)
      this.over.abort()
    }
  }

  /**
   * The script's `console` is ours: we're collecting what it prints instead of letting it
   * write to the host's output.
   */
  private giveConsole(): void {
    const { vm, logs } = this
    const scriptConsole = vm.newObject()
    for (const method of CONSOLE_METHODS) {
      const print = vm.newFunction(method, (...values) => {
        if (!logs.full) {
          logs.add(method, values.map((value) => this.toLogText(value)).join(" "))
        }
      })
      vm.setProp(scriptConsole, method, print)
    }
    vm.setProp(vm.global, "console", scriptConsole)
  }

  /**
   * The script reaches what is outside the VM through these: one function per feature. A global one
   * is called by its name, like `jq`. The others are handed to the shim, which builds `fs` and `Buffer` from them.
   */
  private giveFeatures(): void {
    const { vm } = this
    const fileCalls = vm.newObject()
    for (const feature of this.settings.features.list) {
      const call = vm.newFunction(feature.name, (...given) => this.callFeature(feature, given))
      vm.setProp(feature.global ? vm.global : fileCalls, feature.name, call)
    }
    vm.unwrapResult(vm.callFunction(vm.unwrapResult(vm.evalCode(FILE_SYSTEM_SHIM)), vm.undefined, fileCalls))
  }

  /**
   * One call of the script. It gets a promise right away, and the answer when the feature has it.
   *
   * We're not looking at the arguments: the feature set checks them and decides what to do with them.
   * They are read right away, they don't exist anymore once the function has returned.
   */
  private callFeature({ name, parameters, answersJson }: Feature, given: QuickJSHandle[]): QuickJSHandle {
    const { features, timeoutMs } = this.settings
    const pending = this.vm.newPromise()
    const args = given.slice(0, parameters.length).map((value) => this.toHostValue(value))

    this.unanswered++
    this.calls
      .acquire()
      .then(() => (this.finished ? undefined : features.call(name, args, { signal: this.over.signal, timeoutMs })))
      .then(
        (answer) => this.answered(() => this.resolve(pending, answer, answersJson)),
        (error) => this.answered(() => this.reject(pending, error)),
      )
    return pending.handle
  }

  /**
   * An answer is here: the script gets it, unless the run is over, and takes its next turn.
   */
  private answered(settle: () => void): void {
    this.unanswered--
    this.calls.release()
    this.guarded(() => {
      if (!this.finished) {
        settle()
      }
    })
    this.resume()
  }

  /**
   * Gives the script the answer to a call. JSON answers are parsed inside the VM, on every call:
   * two reads give two separate objects.
   */
  private resolve(pending: QuickJSDeferredPromise, answer: string | Uint8Array | undefined, parses: boolean): void {
    const { vm, meter } = this
    if (answer === undefined) {
      pending.resolve()
      return
    }
    if (!meter.fits(Buffer.byteLength(answer))) {
      return
    }

    // Bytes go in as an `ArrayBuffer` of their own, which the VM copies into its memory.
    const value = meter.unmetered(() =>
      typeof answer === "string"
        ? vm.newString(answer)
        : vm.newArrayBuffer(answer.buffer.slice(answer.byteOffset, answer.byteOffset + answer.byteLength)),
    )
    if (this.mustStop()) {
      return
    }

    // Once the script has the answer, we're letting go of ours: a value we keep a hold on
    // is never freed, and a script that reads a file piece by piece would keep every piece.
    if (!parses) {
      pending.resolve(value)
      value.dispose()
      return
    }
    const parsed = vm.callFunction(this.builtIns.parse, vm.undefined, value)
    value.dispose()
    const outcome = parsed.error ?? parsed.value
    parsed.error ? pending.reject(outcome) : pending.resolve(outcome)
    outcome.dispose()
  }

  /**
   * Gives the script the error of a call that failed, for it to catch.
   */
  private reject(pending: QuickJSDeferredPromise, error: unknown): void {
    const thrown = this.meter.unmetered(() => this.vm.newError(toMessage(error)))
    pending.reject(thrown)
    thrown.dispose()
  }

  /**
   * One turn: lets the script run until it finishes or has to wait, then looks at where it is.
   * Taken at the start, and every time an answer arrives.
   */
  private resume(): void {
    this.guarded(() => {
      if (this.finished) {
        return
      }
      this.runtime.executePendingJobs()

      const stopped = this.mustStop()
      if (stopped) {
        this.fail(stopped)
        return
      }

      const state = this.vm.getPromiseState(this.promise)
      if (state.type === "rejected") {
        this.fail(toScriptError("runtime", this.vm.dump(state.error), this.code))
        return
      }

      // Still waiting. If it's for an answer of ours, we'll be back. If it's not, nothing will ever wake the script up.
      if (state.type === "pending") {
        if (this.unanswered === 0) {
          this.fail(this.settings.failures.neverSettles)
        }
        return
      }
      this.finishWith(state.value)
    })
  }

  /**
   * What the script returned goes back to the model as text:
   * - nothing: there's no result, and that's fine. A script can be there to write a file.
   * - a string: as it is. It can be a report on several lines, or JSON the script wrote itself.
   * - bytes: refused. JSON would turn them into an object with one key per byte.
   * - anything else: as JSON. What JSON can't hold (a function, a circular object) is refused.
   *
   * Writing the text can be what hits a limit, so we're checking them once more.
   */
  private finishWith(returned: QuickJSHandle): void {
    const { vm } = this
    const { notSerializable, binary } = this.settings.failures
    const type = vm.typeof(returned)
    let result: string | undefined
    let refused: SandboxError | undefined
    if (type === "string") {
      result = vm.getString(returned)
    } else if (type !== "undefined") {
      // Asking whether it's bytes runs code of the script when the value is a proxy: it can throw.
      const bytes = vm.callFunction(this.builtIns.isBinary, vm.undefined, returned)
      if (bytes.error) {
        refused = notSerializable
      } else if (vm.dump(bytes.value)) {
        refused = binary
      } else {
        result = this.toJson(returned)
        refused = result === undefined ? notSerializable : undefined
      }
    }
    const error = this.mustStop() ?? refused
    error ? this.fail(error) : this.finish({ ok: true, result, logs: this.logs.logs })
  }

  /**
   * The reason the script has to stop, if there's one: it ran out of memory, or out of time.
   */
  private mustStop(): SandboxError | undefined {
    const { outOfMemory, timedOut } = this.settings.failures
    if (this.stopped === undefined && this.meter.exhausted) {
      this.stopped = outOfMemory
    }
    if (this.stopped === undefined && Date.now() >= this.deadline) {
      this.stopped = timedOut
    }
    return this.stopped
  }

  private fail(error: SandboxError): void {
    this.finish({ ok: false, error, logs: this.logs.logs })
  }

  private finish(result: SandboxResult): void {
    this.finished = true
    this.giveResult(result)
  }

  /**
   * Whatever goes wrong on our side while we're driving the VM ends the run, as a failure of the script.
   * It must never get out: nobody is there to catch it, and it would take the process down.
   */
  private guarded(drive: () => void): void {
    try {
      drive()
    } catch (error) {
      this.fail({ kind: "runtime", message: toMessage(error) })
    }
  }

  /**
   * An argument of the script, on our side. A string is brought over as a string, a number as a number
   * and an `ArrayBuffer` as a copy of its bytes. Anything else is left as `undefined`,
   * which the feature refuses where it needs a value.
   */
  private toHostValue(value: QuickJSHandle): HostValue {
    const { vm } = this
    const type = vm.typeof(value)
    if (type === "string") {
      return vm.getString(value)
    }
    if (type === "number") {
      return vm.getNumber(value)
    }
    const size = vm.dump(vm.unwrapResult(vm.callFunction(this.builtIns.getBufferSize, vm.undefined, value))) as number
    if (size < 0) {
      return undefined
    }

    // What we get is a window on the VM's own memory, which moves and gets reused: we're copying it
    // right away. An empty buffer has no memory at all, so there's nothing to ask for.
    return size === 0 ? new Uint8Array(0) : vm.getArrayBuffer(value).value.slice()
  }

  /**
   * A printed value as text: a string as it is, anything else as JSON.
   */
  private toLogText(value: QuickJSHandle): string | undefined {
    return this.vm.typeof(value) === "string" ? this.vm.getString(value) : this.toJson(value)
  }

  /**
   * JSON text of a value living in the VM, or `undefined` when JSON can't represent it.
   * The text is built inside the VM, so it counts against the script's limits.
   */
  private toJson(value: QuickJSHandle): string | undefined {
    const { vm } = this
    const json = vm.callFunction(this.builtIns.stringify, vm.undefined, value)
    return json.error || vm.typeof(json.value) !== "string" ? undefined : vm.getString(json.value)
  }
}
