import type { Log } from "../types.js"
import { LOGS_TRUNCATED, MAX_LOG_CHARS } from "./constants.js"

/**
 * What a script printed. The logs live in our memory, not in the VM's: they're capped, or a script
 * that prints in a loop would fill it. What comes after the cap is dropped, and the model is told so.
 */
export class LogCollector {
  public readonly logs: Log[] = []
  private chars = 0

  /**
   * True once the cap is reached: there's no point in reading what the script prints next.
   */
  public get full(): boolean {
    return this.chars >= MAX_LOG_CHARS
  }

  /**
   * Keeps one print, or the part of it that still fits.
   */
  public add(level: Log["level"], text: string): void {
    const content = text.slice(0, MAX_LOG_CHARS - this.chars)
    this.chars += content.length
    this.logs.push({ level, content })
    if (this.full) {
      this.logs.push({ level: "warn", content: LOGS_TRUNCATED })
    }
  }
}
