/**
 * How a script asks for the content of a file, and how it gives it when writing:
 * as text, as base64 text, or as bytes.
 */
export type Encoding = "utf-8" | "base64" | "buffer"

/**
 * The encodings a script can name, as models write them, and what we call them.
 */
const ENCODINGS: Record<string, Encoding> = {
  "utf-8": "utf-8",
  utf8: "utf-8",
  base64: "base64",
  buffer: "buffer",
}

/**
 * The encoding a script asked for, or the one Node uses when none is given: a buffer when reading,
 * text when writing a string.
 */
export function parseEncoding(given: unknown, fallback: Encoding): Encoding {
  if (given === undefined || given === null) {
    return fallback
  }
  const encoding = typeof given === "string" ? ENCODINGS[given.toLowerCase()] : undefined
  if (encoding === undefined) {
    throw new Error(`Unknown encoding: ${JSON.stringify(given)}. Use "utf-8", "base64" or "buffer".`)
  }
  return encoding
}

/**
 * True for a position in a file: a whole number of bytes, from 0.
 */
export function isPosition(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

/**
 * The same bytes as base64 text, without copying them first.
 */
export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
}

/**
 * What a script wants to put in a file, as the file system takes it: text or bytes.
 * `usage` names the call, for the message the model reads when the data is not something we can write.
 */
export function parseContent(data: unknown, encoding: Encoding, usage: string): string | Uint8Array {
  if (data instanceof Uint8Array) {
    return data
  }
  if (typeof data !== "string") {
    throw new Error(`${usage}: data must be a string or bytes (a Uint8Array or an ArrayBuffer).`)
  }
  if (encoding === "utf-8") {
    return data
  }
  if (encoding === "buffer") {
    throw new Error(`${usage}: "buffer" is for bytes. For a string, use "utf-8" or "base64".`)
  }

  // Node decodes whatever it's given and skips what it doesn't understand: a file would be written
  // with the wrong content and nobody would know.
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new Error(`${usage}: data is not valid base64.`)
  }
  return Buffer.from(data, "base64")
}
