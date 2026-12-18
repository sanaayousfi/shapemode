import { v4 } from "uuid"


export function stringify(input: unknown): string {
    if (typeof input === "string") {
        return input
    }

    return JSON.stringify(input)
}

export function getId(): string {
    return v4()
}