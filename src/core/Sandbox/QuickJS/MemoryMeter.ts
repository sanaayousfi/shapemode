import { INITIAL_PAGES, MAX_PAGES, PAGE_BYTES } from "./constants.js"

/**
 * `WebAssembly` exists in Node, but its types come with the DOM ones, which we don't load.
 * This is the little we're using.
 */
type WasmMemory = { buffer: ArrayBuffer; grow(pages: number): number }
declare const WebAssembly: {
  Memory: new (size: { initial: number; maximum: number }) => WasmMemory
}

/**
 * The memory of one VM, and its cap.
 *
 * QuickJS has a memory limit of its own, but in a WebAssembly build it doesn't know the size of what
 * it allocates, and lets a script grow far beyond it. So the limit is applied from the outside:
 * the VM's memory is ours, and it has to go through us to grow.
 *
 * The cap is rounded up to the size of an empty VM, and never exceeds the most a VM can hold.
 */
export class MemoryMeter {
  /** The memory to build the VM on. */
  public readonly memory: WasmMemory

  private readonly budgetPages: number
  private metered = true
  private denied = false

  public constructor(memoryBytes: number) {
    this.budgetPages = Math.min(Math.max(Math.ceil(memoryBytes / PAGE_BYTES), INITIAL_PAGES), MAX_PAGES)
    this.memory = new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: 32768 })

    const grow = this.memory.grow.bind(this.memory)
    this.memory.grow = (pages: number): number => {
      this.denied = this.metered && this.pages + pages > this.budgetPages
      if (this.denied) {
        throw new RangeError("The memory cap is reached.")
      }
      return grow(pages)
    }
  }

  /**
   * True when the VM asked for more memory than it can have: the script is out of memory.
   */
  public get exhausted(): boolean {
    return this.denied
  }

  /**
   * Whether this many bytes can enter the VM at all. Data bigger than the whole VM can't:
   * there's no need to try, the script is out of memory.
   */
  public fits(bytes: number): boolean {
    if (bytes > this.budgetPages * PAGE_BYTES) {
      this.denied = true
    }
    return !this.denied
  }

  /**
   * Lifts the cap while we're writing something into the VM ourselves: an allocation that fails
   * on our side of the fence would corrupt the VM and could hang it. The size is checked right after instead.
   */
  public unmetered<T>(write: () => T): T {
    this.metered = false
    try {
      return write()
    } finally {
      this.metered = true
      this.denied = this.pages > this.budgetPages
    }
  }

  private get pages(): number {
    return this.memory.buffer.byteLength / PAGE_BYTES
  }
}
