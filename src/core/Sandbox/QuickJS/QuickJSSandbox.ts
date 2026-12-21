import releaseSyncVariant from "@jitl/quickjs-wasmfile-release-sync"
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSHandle,
  type QuickJSSyncVariant,
} from "quickjs-emscripten-core"
import { FEATURES, FILE_SYSTEM_SHIM } from "../constants.js"
import { Sandbox } from "../Sandbox.js"
import type { Log, SandboxError, SandboxInput, SandboxResult } from "../types.js"
import { toMessage } from "../utils.js"
import { BUILT_INS, CONSOLE_METHODS, INITIAL_PAGES, MAX_PAGES, PAGE_BYTES } from "./constants.js"

/**
 * The package's types describe it as a CommonJS module, where the variant would be under `.default`.
 * We're loading it as an ES module, where it's the default export itself.
 */
const variant = releaseSyncVariant as unknown as QuickJSSyncVariant

/**
 * `WebAssembly` exists in Node, but its types come with the DOM ones, which we don't load.
 * This is the little we're using.
 */
declare const WebAssembly: {
  Memory: new (size: { initial: number; maximum: number }) => { buffer: ArrayBuffer; grow(pages: number): number }
}

/**
 * The script is the body of a function we build, and QuickJS counts lines from the top of that function:
 * its header takes two lines, so line 1 of the script is line 3 for QuickJS.
 */
const HEADER_LINES = 2

/**
 * Where an error comes from, as QuickJS writes it in the stack. A syntax error has the position on its own.
 * At run time, we want the first function of the script in the stack, written between parentheses:
 * a position on its own is one inside a text given to `JSON.parse`, not one in the script.
 */
const POSITION = { syntax: /at <input>:(\d+)/, runtime: /\(<input>:(\d+)/ } as const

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
export class QuickJSSandbox extends Sandbox {
  public async run(input: SandboxInput): Promise<SandboxResult> {
    const logs: Log[] = []
    const deadline = Date.now() + this.timeoutMs

    /**
     * QuickJS has a memory limit of its own, but in a WebAssembly build it doesn't know the size of what
     * it allocates, and lets a script grow far beyond it. So we're limiting the memory from the outside:
     * the VM's memory is ours, and it has to go through us to grow.
     *
     * `denied` is true when the last attempt to grow was refused: the VM is out of memory.
     * While we're writing something into the VM ourselves, `unmetered` lifts the cap: an allocation that fails
     * on our side of the fence would corrupt the VM and could hang it. We're checking the size right after instead.
     */
    const budgetPages = Math.min(Math.max(Math.ceil(this.memoryBytes / PAGE_BYTES), INITIAL_PAGES), MAX_PAGES)
    const memory = new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: 32768 })
    const growMemory = memory.grow.bind(memory)
    let denied = false
    let metered = true
    memory.grow = (pages: number): number => {
      denied = metered && memory.buffer.byteLength / PAGE_BYTES + pages > budgetPages
      if (denied) {
        throw new RangeError("The memory cap is reached.")
      }
      return growMemory(pages)
    }
    const unmetered = <T>(write: () => T): T => {
      metered = false
      try {
        return write()
      } finally {
        metered = true
        denied = memory.buffer.byteLength / PAGE_BYTES > budgetPages
      }
    }

    /**
     * Why the script has to stop, if it has to. Once there's a reason, it stays: the VM is not touched again.
     */
    const { timedOut, outOfMemory, notSerializable, binary, neverSettles } = this.failures
    let stop: SandboxError | undefined
    const halt = (): SandboxError | undefined => {
      if (stop === undefined && denied) {
        stop = outOfMemory
      }
      if (stop === undefined && Date.now() >= deadline) {
        stop = timedOut
      }
      return stop
    }

    /**
     * A new VM for this run.
     */
    const quickJs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: memory }))
    const runtime = quickJs.newRuntime()
    const vm = runtime.newContext()

    const builtIns = vm.unwrapResult(vm.evalCode(BUILT_INS))
    const [parse, stringify, AsyncFunction, start, isBinary, getBufferSize] = [0, 1, 2, 3, 4, 5].map((index) =>
      vm.getProp(builtIns, index),
    ) as [QuickJSHandle, QuickJSHandle, QuickJSHandle, QuickJSHandle, QuickJSHandle, QuickJSHandle]

    /**
     * JSON text of a value living in the VM, or `undefined` when JSON can't represent it.
     * The text is built inside the VM, so it counts against the script's limits.
     */
    const toJson = (value: QuickJSHandle): string | undefined => {
      const json = vm.callFunction(stringify, vm.undefined, value)
      return json.error || vm.typeof(json.value) !== "string" ? undefined : vm.getString(json.value)
    }

    /**
     * The script's `console` is ours: we're collecting what it prints instead of letting it
     * write to the host's output.
     */
    const scriptConsole = vm.newObject()
    for (const method of CONSOLE_METHODS) {
      const print = vm.newFunction(method, (...values) => {
        logs.push({
          level: method,
          content: values
            .map((value) => (vm.typeof(value) === "string" ? vm.getString(value) : toJson(value)))
            .join(" "),
        })
      })
      vm.setProp(scriptConsole, method, print)
    }
    vm.setProp(vm.global, "console", scriptConsole)

    /**
     * From here on, things happen when they happen: the script runs, waits for an answer, runs again.
     * `finish` is called once, with the result of the run.
     */
    let done = false
    let resolveOutcome!: (result: SandboxResult) => void
    const outcome = new Promise<SandboxResult>((resolve) => {
      resolveOutcome = resolve
    })
    const finish = (result: SandboxResult): void => {
      done = true
      resolveOutcome(result)
    }

    /**
     * The script reaches its files through these. Every call gets a promise right away, and the answer
     * when we have it. JSON answers are parsed inside the VM, on every call: two reads give
     * two separate objects.
     *
     * We're not looking at the arguments: `callFeature` checks them and decides what to do with them.
     * They are read right away, they don't exist anymore once the function has returned.
     * A string is brought over as a string, a number as a number and an `ArrayBuffer` as a copy of its bytes.
     * Anything else is left as `undefined`, which `callFeature` refuses where it needs a value.
     */
    const toHostValue = (value: QuickJSHandle): string | number | Uint8Array | undefined => {
      const type = vm.typeof(value)
      if (type === "string") {
        return vm.getString(value)
      }
      if (type === "number") {
        return vm.getNumber(value)
      }
      const size = vm.dump(vm.unwrapResult(vm.callFunction(getBufferSize, vm.undefined, value))) as number
      if (size < 0) {
        return undefined
      }

      /**
       * What we get is a window on the VM's own memory, which moves and gets reused: we're copying it
       * right away. An empty buffer has no memory at all, so there's nothing to ask for.
       */
      return size === 0 ? new Uint8Array(0) : vm.getArrayBuffer(value).value.slice()
    }

    let reads = 0
    const features = vm.newObject()
    for (const { name, arity, parse: parsesAnswer } of FEATURES) {
      const feature = vm.newFunction(name, (...given) => {
        const pending = vm.newPromise()
        reads++
        const args = given.slice(0, arity).map(toHostValue)
        Promise.resolve()
          .then(() => this.callFeature(name, args))
          .then(
            (answer) => (): void => {
              if (answer === undefined) {
                pending.resolve()
                return
              }

              /**
               * Data that is bigger than the whole VM can't fit: no need to try.
               */
              if (Buffer.byteLength(answer) > budgetPages * PAGE_BYTES) {
                denied = true
                return
              }

              /**
               * Bytes go in as an `ArrayBuffer` of their own, which the VM copies into its memory.
               */
              const value = unmetered(() =>
                typeof answer === "string"
                  ? vm.newString(answer)
                  : vm.newArrayBuffer(answer.buffer.slice(answer.byteOffset, answer.byteOffset + answer.byteLength)),
              )
              if (halt()) {
                return
              }

              /**
               * Once the script has the answer, we're letting go of ours: a value we keep a hold on
               * is never freed, and a script that reads a file piece by piece would keep every piece.
               */
              if (!parsesAnswer) {
                pending.resolve(value)
                value.dispose()
                return
              }
              const parsed = vm.callFunction(parse, vm.undefined, value)
              value.dispose()
              const outcome = parsed.error ?? parsed.value
              parsed.error ? pending.reject(outcome) : pending.resolve(outcome)
              outcome.dispose()
            },
            (error) => (): void => {
              const thrown = unmetered(() => vm.newError(toMessage(error)))
              pending.reject(thrown)
              thrown.dispose()
            },
          )
          .then((settle) => {
            reads--
            if (!done) {
              settle()
            }
            resume()
          })
        return pending.handle
      })
      vm.setProp(features, name, feature)
    }
    vm.unwrapResult(vm.callFunction(vm.unwrapResult(vm.evalCode(FILE_SYSTEM_SHIM)), vm.undefined, features))

    /**
     * Building the function is where a syntax error shows up, before anything runs.
     */
    const script = unmetered(() => vm.callFunction(AsyncFunction, vm.undefined, vm.newString(input.code)))
    if (script.error) {
      return { ok: false, error: toError("syntax", vm.dump(script.error), input.code), logs }
    }
    const running = vm.unwrapResult(vm.callFunction(start, vm.undefined, script.value))

    /**
     * Everything is in place, the limits apply from now on. QuickJS calls the interrupt handler every
     * few thousand operations: answering true stops the script on the spot, with an error it can't catch.
     */
    runtime.setInterruptHandler(() => halt() !== undefined)

    /**
     * Lets the script run until it finishes or has to wait, then looks at where it is.
     * Called at the start, and every time some data arrives.
     */
    const resume = (): void => {
      if (done) {
        return
      }
      runtime.executePendingJobs()

      const stopped = halt()
      if (stopped) {
        finish({ ok: false, error: stopped, logs })
        return
      }

      const state = vm.getPromiseState(running)
      if (state.type === "rejected") {
        finish({ ok: false, error: toError("runtime", vm.dump(state.error), input.code), logs })
        return
      }

      /**
       * Still waiting. If it's for an answer of ours, we'll be back. If it's not, nothing will ever wake the script up.
       */
      if (state.type === "pending") {
        if (reads === 0) {
          finish({ ok: false, error: neverSettles, logs })
        }
        return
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
      const type = vm.typeof(state.value)
      let result: string | undefined
      let refused: SandboxError | undefined
      if (type === "string") {
        result = vm.getString(state.value)
      } else if (vm.dump(vm.unwrapResult(vm.callFunction(isBinary, vm.undefined, state.value)))) {
        refused = binary
      } else if (type !== "undefined") {
        result = toJson(state.value)
        refused = result === undefined ? notSerializable : undefined
      }
      const error = halt() ?? refused
      finish(error ? { ok: false, error, logs } : { ok: true, result, logs })
    }

    /**
     * The interrupt handler only stops a script that is running. This timer is for the one that is waiting
     * for an answer that doesn't come.
     */
    const timer = setTimeout(() => finish({ ok: false, error: timedOut, logs }), this.timeoutMs)
    resume()
    try {
      return await outcome
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * What the script threw, with the line of the script it comes from when QuickJS knows it.
 * A thrown value that is not an error has no stack, so no line. The line is kept within the script:
 * a syntax error at the very end is reported by QuickJS on the line after the last one.
 */
function toError(kind: "syntax" | "runtime", thrown: unknown, code: string): SandboxError {
  const message = toMessage(thrown)
  const stack = typeof thrown === "object" && thrown !== null && "stack" in thrown ? String(thrown.stack) : ""
  const position = POSITION[kind].exec(stack)
  if (!position) {
    return { kind, message }
  }
  const line = Math.min(Math.max(Number(position[1]) - HEADER_LINES, 1), code.split("\n").length)
  return { kind, message, line }
}
