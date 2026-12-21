import type { Store } from "./types.js"

/**
 * Very simple store that keeps everything in memory. It's used as default
 * if the user doesn't provide one. It's good enough for most cases.
 */
export class InMemoryStore implements Store {
  private readonly data = new Map<string, string>()

  public async set(key: string, value: string): Promise<void> {
    this.data.set(key, value)
  }

  public async get(key: string): Promise<string | undefined> {
    return this.data.get(key)
  }
}
