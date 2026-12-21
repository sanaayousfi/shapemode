import { describe, expect, it } from "vitest"
import { InMemoryStore } from "../../src/core/InMemoryStore.js"

describe("InMemoryStore", () => {
  it("returns what was stored", async () => {
    const store = new InMemoryStore()
    await store.set("a", "value")
    await expect(store.get("a")).resolves.toBe("value")
  })

  it("keeps keys separate", async () => {
    const store = new InMemoryStore()
    await store.set("a", "1")
    await store.set("b", "2")
    await expect(store.get("a")).resolves.toBe("1")
    await expect(store.get("b")).resolves.toBe("2")
  })

  it("overwrites an existing key", async () => {
    const store = new InMemoryStore()
    await store.set("a", "old")
    await store.set("a", "new")
    await expect(store.get("a")).resolves.toBe("new")
  })

  it("stores an empty string as a real value", async () => {
    const store = new InMemoryStore()
    await store.set("a", "")
    await expect(store.get("a")).resolves.toBe("")
  })

  it("resolves to undefined for an unknown key", async () => {
    await expect(new InMemoryStore().get("missing")).resolves.toBeUndefined()
  })

  it("does not share data between instances", async () => {
    const first = new InMemoryStore()
    await first.set("a", "value")
    await expect(new InMemoryStore().get("a")).resolves.toBeUndefined()
  })
})
