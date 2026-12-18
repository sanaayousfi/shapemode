export interface Store {
    set(key: string, value: string): void
    get(key: string): string
}

export class InMemoryStore implements Store {
    private readonly data = new Map<string, string>

    public set(key: string, value: string): void {
        this.data.set(key, value)
    }
    get(key: string): string {
        const value = this.data.get(key)
        if (!value) {
            throw new Error(`No value in store for key "${key}"`)
        }
        return value
    }
}

