/**
 * Guest code: it runs inside the sandbox, not here. It's sent there as text, so it can't use anything
 * from outside its own body: no import, nothing from the module around it.
 *
 * `fs.createReadStream` reads a file in pieces, with Node's options: `encoding`, `start`, `end` (included)
 * and `highWaterMark`, the size of a piece. A script goes through it with `for await`, or listens
 * to `data`, `end` and `error`. Each piece is one `read`: nothing stays open between two of them.
 */
export function createReadStreams(features, Buffer, { toEncoding, parseTextEncoding }) {
  const then = Promise.prototype.then
  const settled = Promise.resolve.bind(Promise)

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
    for (const [name, value, least] of [
      ["start", start, 0],
      ["end", end, 0],
      ["highWaterMark", size, 1],
    ]) {
      if (!(Number.isSafeInteger(value) && value >= least) && !(name === "end" && value === Infinity)) {
        throw new RangeError(
          `The value of "${name}" is out of range. It must be a whole number >= ${least}. Received ${value}`,
        )
      }
    }
    if (start > end) {
      throw new RangeError(
        `The value of "start" is out of range. It must be <= "end" (here: ${end}). Received ${start}`,
      )
    }
    const asked = toEncoding(given)
    let encoding = asked === undefined || asked === null || asked === "buffer" ? null : parseTextEncoding(asked)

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
          throw new Error(`A read stream has no "${event}" event: use data, end, error or close.`)
        }
        listeners[event].push(listener)
        if (event === "data" && !flowing) {
          flowing = true
          flow()
        }
        return stream
      },
      setEncoding: (name) => {
        encoding = parseTextEncoding(name)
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

  return createReadStream
}
