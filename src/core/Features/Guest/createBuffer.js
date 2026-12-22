/**
 * Guest code: it runs inside the sandbox, not here. It's sent there as text, so it can't use anything
 * from outside its own body: no import, nothing from the module around it.
 *
 * `Buffer` is what Node gives for bytes: a `Uint8Array` that knows how to turn itself into text.
 * That's what makes `JSON.parse(await fs.readFile(path))` work without an encoding, as it does in Node.
 * It has what scripts use the most: `toString`, `Buffer.from`, `Buffer.concat` and `Buffer.isBuffer`.
 */
export function createBuffer({ parseTextEncoding, decodeUtf8, encodeUtf8, encodeBase64, decodeBase64 }) {
  const Bytes = Uint8Array
  const Raw = ArrayBuffer
  const isView = ArrayBuffer.isView

  class Buffer extends Bytes {
    toString(encoding) {
      return parseTextEncoding(encoding) === "base64" ? encodeBase64(this) : decodeUtf8(this)
    }
    static from(data, encoding) {
      if (typeof data === "string") {
        return new Buffer(parseTextEncoding(encoding) === "base64" ? decodeBase64(data) : encodeUtf8(data))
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

  return Buffer
}
