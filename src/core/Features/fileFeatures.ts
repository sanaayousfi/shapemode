import { isPosition, parseContent, parseEncoding, toBase64 } from "./encoding.js"
import type { Feature, FeatureAnswer, FeatureContext } from "./Feature.js"

/**
 * The calls a script has on its files, which the sandbox builds `fs` from. They take their arguments
 * as Node's `fs` does: without an encoding, reading gives the bytes and a string is written as text.
 */
const readFile: Feature = {
  name: "readFile",
  usage: "fs.readFile(path, encoding?)",
  parameters: [
    { name: "path", type: "string" },
    { name: "encoding", optional: true },
  ],
  answersJson: false,
  async run([path, encoding]: unknown[], { files }: FeatureContext): FeatureAnswer {
    files.check(path as string)
    const wanted = parseEncoding(encoding, "buffer")
    if (wanted === "utf-8") {
      return files.readText(path as string)
    }
    const bytes = await files.readFile(path as string)
    return wanted === "base64" ? toBase64(bytes) : bytes
  },
}

const writeFile: Feature = {
  name: "writeFile",
  usage: "fs.writeFile(path, data, encoding?)",
  parameters: [{ name: "path", type: "string" }, { name: "data" }, { name: "encoding", optional: true }],
  answersJson: false,
  async run([path, data, encoding]: unknown[], { files }: FeatureContext): FeatureAnswer {
    files.check(path as string, "write")
    await files.writeFile(path as string, parseContent(data, parseEncoding(encoding, "utf-8"), this.usage))
    return undefined
  },
}

/**
 * Not a call a script makes itself: it reads a part of a file, from one byte to another,
 * and it's what `fs.createReadStream` is built on.
 */
const read: Feature = {
  name: "read",
  usage: "fs.createReadStream(path, options?)",
  parameters: [{ name: "path", type: "string" }, { name: "start" }, { name: "end" }],
  answersJson: false,
  async run([path, start, end]: unknown[], { files }: FeatureContext): FeatureAnswer {
    files.check(path as string)
    if (!isPosition(start) || !isPosition(end) || start > end) {
      throw new Error(`${this.usage}: start and end must be whole numbers from 0, with start <= end.`)
    }
    return files.read(path as string, start, end)
  },
}

const readdir: Feature = {
  name: "readdir",
  usage: "fs.readdir(path)",
  parameters: [{ name: "path", type: "string" }],
  answersJson: true,
  async run([path]: unknown[], { files }: FeatureContext): FeatureAnswer {
    return JSON.stringify(await files.readdir(path as string))
  },
}

const stat: Feature = {
  name: "stat",
  usage: "fs.stat(path)",
  parameters: [{ name: "path", type: "string" }],
  answersJson: true,
  async run([path]: unknown[], { files }: FeatureContext): FeatureAnswer {
    return JSON.stringify(await files.stat(path as string))
  },
}

const unlink: Feature = {
  name: "unlink",
  usage: "fs.unlink(path)",
  parameters: [{ name: "path", type: "string" }],
  answersJson: false,
  async run([path]: unknown[], { files }: FeatureContext): FeatureAnswer {
    await files.unlink(path as string)
    return undefined
  },
}

export const FILE_FEATURES: readonly Feature[] = [readFile, writeFile, read, readdir, stat, unlink]
