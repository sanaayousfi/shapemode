import type { Encoding } from "./types.js"

/**
 * The features a script has on top of the JavaScript language: the calls on its files, and `jq`.
 * For each one:
 * - `usage` is what the model reads when it gets the arguments wrong,
 * - `arity` is how many arguments it takes at most: what comes after is ignored,
 * - `strings` is how many of them, from the first, have to be there and be strings,
 * - `parse` tells whether the answer is JSON text to parse for the script, or something to hand over as it is.
 *
 * `read` is not a call a script makes itself: it reads a part of a file, from one byte to another,
 * and it's what `fs.createReadStream` is built on.
 */
export const FEATURES = [
  { name: "readFile", usage: "fs.readFile(path, encoding?)", arity: 2, strings: 1, parse: false },
  { name: "writeFile", usage: "fs.writeFile(path, data, encoding?)", arity: 3, strings: 1, parse: false },
  { name: "read", usage: "fs.createReadStream(path, options?)", arity: 3, strings: 1, parse: false },
  { name: "readdir", usage: "fs.readdir(path)", arity: 1, strings: 1, parse: true },
  { name: "stat", usage: "fs.stat(path)", arity: 1, strings: 1, parse: true },
  { name: "unlink", usage: "fs.unlink(path)", arity: 1, strings: 1, parse: false },
  { name: "jq", usage: "jq(path, filter)", arity: 2, strings: 2, parse: true },
] as const

/**
 * The encodings a script can name, as models write them, and what we call them.
 */
export const ENCODINGS: Record<string, Encoding> = {
  "utf-8": "utf-8",
  utf8: "utf-8",
  base64: "base64",
  buffer: "buffer",
}

/**
 * JavaScript for the script's side: a function that takes an object holding the features above
 * and gives the script its `fs`, its `Buffer` and its `jq`. Any sandbox that runs JavaScript can evaluate it as it is.
 *
 * Models know Node's `fs` by heart, so a script gets the same calls, with the same arguments and the same
 * answers. `require("fs")` and `fs.promises` give this same object. The synchronous calls can't exist,
 * the answer comes later: they throw a message that names the call to use instead.
 *
 * - `Buffer` is what Node gives for bytes: a `Uint8Array` that knows how to turn itself into text.
 *   That's what makes `JSON.parse(await fs.readFile(path))` work without an encoding, as it does in Node.
 *   It has what scripts use the most: `toString`, `Buffer.from`, `Buffer.concat` and `Buffer.isBuffer`.
 * - `fs.readFile` gives a `Buffer` without an encoding, and text with one.
 * - `fs.createReadStream` reads a file in pieces, with Node's options: `encoding`, `start`, `end` (included)
 *   and `highWaterMark`, the size of a piece. A script goes through it with `for await`, or listens
 *   to `data`, `end` and `error`. Each piece is one `read`: nothing stays open between two of them.
 *
 * Bytes cross as an `ArrayBuffer`, in both directions, and that's all a sandbox has to carry.
 * Text is decoded here, in the script's own memory, when it comes from a `Buffer`.
 *
 * None of these is an async function, on purpose: a failure has to reach the script as the sandbox made it.
 * Going through one more function would put that function in the error's stack, in place of the line
 * of the script that made the call.
 */
export const FILE_SYSTEM_SHIM = `(features) => {
  const Bytes = Uint8Array
  const Raw = ArrayBuffer
  const isView = ArrayBuffer.isView
  const then = Promise.prototype.then
  const settled = Promise.resolve.bind(Promise)
  const fromCharCode = String.fromCharCode
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  const VALUES = {}
  for (let index = 0; index < 64; index++) {
    VALUES[ALPHABET[index]] = index
  }
  VALUES["-"] = 62
  VALUES["_"] = 63

  const toEncoding = (options) => (typeof options === "object" && options !== null ? options.encoding : options)

  // The encoding of a Buffer's text: "utf8" or "base64".
  const toTextEncoding = (encoding) => {
    const name = encoding === undefined || encoding === null ? "utf8" : String(encoding).toLowerCase()
    if (name === "utf8" || name === "utf-8") {
      return "utf8"
    }
    if (name === "base64") {
      return "base64"
    }
    throw new Error("Unknown encoding: " + JSON.stringify(encoding) + '. Use "utf-8" or "base64".')
  }

  // Bytes to text. What is not UTF-8 becomes U+FFFD, as in Node.
  const decodeUtf8 = (bytes) => {
    const length = bytes.length
    let text = ""
    let codes = []
    let index = 0
    while (index < length) {
      const first = bytes[index++]
      let code = first
      if (first >= 0x80) {
        const more = first >= 0xf0 && first < 0xf8 ? 3 : first >= 0xe0 && first < 0xf0 ? 2 : first >= 0xc2 && first < 0xe0 ? 1 : -1
        code = more === 3 ? first & 0x07 : more === 2 ? first & 0x0f : first & 0x1f
        let read = 0
        while (read < more && index < length && (bytes[index] & 0xc0) === 0x80) {
          code = (code << 6) | (bytes[index++] & 0x3f)
          read++
        }
        const smallest = more === 3 ? 0x10000 : more === 2 ? 0x800 : 0x80
        if (more < 0 || read < more || code < smallest || code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) {
          code = 0xfffd
        }
      }
      if (code > 0xffff) {
        codes.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff))
      } else {
        codes.push(code)
      }
      if (codes.length >= 4096) {
        text += fromCharCode.apply(null, codes)
        codes = []
      }
    }
    return text + fromCharCode.apply(null, codes)
  }

  // Text to bytes.
  const encodeUtf8 = (text) => {
    const bytes = []
    for (let index = 0; index < text.length; index++) {
      let code = text.codePointAt(index)
      if (code > 0xffff) {
        index++
      } else if (code >= 0xd800 && code < 0xe000) {
        code = 0xfffd
      }
      if (code < 0x80) {
        bytes.push(code)
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
      } else if (code < 0x10000) {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
      } else {
        bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
      }
    }
    return bytes
  }

  const encodeBase64 = (bytes) => {
    const length = bytes.length
    let text = ""
    let part = ""
    for (let index = 0; index < length; index += 3) {
      const a = bytes[index]
      const b = index + 1 < length ? bytes[index + 1] : 0
      const c = index + 2 < length ? bytes[index + 2] : 0
      part += ALPHABET[a >> 2] + ALPHABET[((a & 3) << 4) | (b >> 4)]
      part += index + 1 < length ? ALPHABET[((b & 15) << 2) | (c >> 6)] : "="
      part += index + 2 < length ? ALPHABET[c & 63] : "="
      if (part.length >= 4096) {
        text += part
        part = ""
      }
    }
    return text + part
  }

  // Base64 text to bytes. What is not base64 is skipped, as in Node.
  const decodeBase64 = (text) => {
    const bytes = []
    let bits = 0
    let count = 0
    for (let index = 0; index < text.length; index++) {
      const value = VALUES[text[index]]
      if (value === undefined) {
        continue
      }
      bits = (bits << 6) | value
      count += 6
      if (count >= 8) {
        count -= 8
        bytes.push((bits >> count) & 0xff)
      }
    }
    return bytes
  }

  class Buffer extends Bytes {
    toString(encoding) {
      return toTextEncoding(encoding) === "base64" ? encodeBase64(this) : decodeUtf8(this)
    }
    static from(data, encoding) {
      if (typeof data === "string") {
        return new Buffer(toTextEncoding(encoding) === "base64" ? decodeBase64(data) : encodeUtf8(data))
      }
      if (data instanceof Raw) {
        return new Buffer(data.slice(0))
      }
      if (isView(data)) {
        return new Buffer(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
      }
      return new Buffer(data)
    }
    static concat(list) {
      let length = 0
      for (const piece of list) {
        length += piece.length
      }
      const whole = new Buffer(length)
      let offset = 0
      for (const piece of list) {
        whole.set(piece, offset)
        offset += piece.length
      }
      return whole
    }
    static isBuffer(value) {
      return value instanceof Buffer
    }
  }

  // How many bytes at the end of a piece can't be turned into text yet: the rest comes with the next piece.
  const getIncomplete = (bytes, encoding) => {
    if (encoding === "base64") {
      return bytes.length % 3
    }
    for (let back = 1; back <= 3 && back <= bytes.length; back++) {
      const byte = bytes[bytes.length - back]
      if ((byte & 0xc0) !== 0x80) {
        const needed = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
        return needed > back ? back : 0
      }
    }
    return 0
  }

  const createReadStream = (path, options) => {
    const given = typeof options === "string" ? { encoding: options } : options || {}
    const start = given.start === undefined ? 0 : given.start
    const end = given.end === undefined ? Infinity : given.end
    const size = given.highWaterMark === undefined ? 65536 : given.highWaterMark
    for (const [name, value, least] of [["start", start, 0], ["end", end, 0], ["highWaterMark", size, 1]]) {
      if (!(Number.isSafeInteger(value) && value >= least) && !(name === "end" && value === Infinity)) {
        throw new RangeError('The value of "' + name + '" is out of range. It must be a whole number >= ' + least + ". Received " + value)
      }
    }
    if (start > end) {
      throw new RangeError('The value of "start" is out of range. It must be <= "end" (here: ' + end + "). Received " + start)
    }
    const asked = toEncoding(given)
    let encoding = asked === undefined || asked === null || asked === "buffer" ? null : toTextEncoding(asked)

    let position = start
    let finished = false
    let carried = new Buffer(0)
    const over = { done: true, value: undefined }

    // The next piece, as an iterator gives it.
    const pull = () => {
      if (finished) {
        return settled(over)
      }
      const last = Math.min(position + size - 1, end)
      return then.call(features.read(path, position, last), (answer) => {
        let bytes = new Buffer(answer)
        position += bytes.length
        if (bytes.length < last - (position - bytes.length) + 1 || position > end) {
          finished = true
        }
        if (encoding === null) {
          return bytes.length === 0 ? over : { done: false, value: bytes }
        }
        if (carried.length > 0) {
          bytes = Buffer.concat([carried, bytes])
        }
        const kept = finished ? 0 : getIncomplete(bytes, encoding)
        carried = bytes.slice(bytes.length - kept)
        const text = bytes.subarray(0, bytes.length - kept).toString(encoding)
        if (text !== "") {
          return { done: false, value: text }
        }
        return finished ? over : pull()
      })
    }

    const listeners = { data: [], end: [], error: [], close: [] }
    const emit = (event, value) => {
      for (const listener of [...listeners[event]]) {
        listener(value)
      }
    }
    const flow = () =>
      then.call(
        pull(),
        (step) => {
          if (step.done) {
            emit("end")
            emit("close")
            return undefined
          }
          emit("data", step.value)
          return flow()
        },
        (error) => {
          emit("error", error)
          emit("close")
        },
      )
    let flowing = false

    const stream = {
      path,
      [Symbol.asyncIterator]: () => ({
        next: pull,
        return: () => {
          finished = true
          return settled(over)
        },
      }),
      on: (event, listener) => {
        if (listeners[event] === undefined) {
          throw new Error('A read stream has no "' + event + '" event: use data, end, error or close.')
        }
        listeners[event].push(listener)
        if (event === "data" && !flowing) {
          flowing = true
          flow()
        }
        return stream
      },
      setEncoding: (name) => {
        encoding = toTextEncoding(name)
        return stream
      },
      destroy: () => {
        finished = true
        return stream
      },
    }
    stream.once = stream.on
    stream.addListener = stream.on
    return stream
  }

  const fs = {
    readFile: (path, options) =>
      then.call(features.readFile(path, toEncoding(options)), (answer) =>
        answer instanceof Raw ? new Buffer(answer) : answer,
      ),
    writeFile: (path, data, options) => {
      const bytes = isView(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data
      return features.writeFile(path, bytes, toEncoding(options))
    },
    readdir: features.readdir,
    stat: features.stat,
    unlink: features.unlink,
  }
  for (const name of Object.keys(fs)) {
    fs[name + "Sync"] = () => {
      throw new Error("fs." + name + "Sync is not available: use await fs." + name + " instead.")
    }
  }
  fs.createReadStream = createReadStream
  fs.promises = fs
  globalThis.fs = fs
  globalThis.Buffer = Buffer
  globalThis.jq = features.jq
  globalThis.require = (name) => {
    if (/^(node:)?fs(\\/promises)?$/.test(name)) {
      return fs
    }
    throw new Error('Module "' + name + '" is not available: a script only has fs.')
  }
}`

/**
 * What a path can't hold: a backslash, and the control characters (null byte, new line, tab...).
 * Everything else is allowed in a name: spaces, accents, punctuation.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we're looking for.
export const FORBIDDEN_CHARACTERS = /[\\\u0000-\u001f\u007f]/
