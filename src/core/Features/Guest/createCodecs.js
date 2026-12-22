/**
 * Guest code: it runs inside the sandbox, not here. It's sent there as text, so it can't use anything
 * from outside its own body: no import, nothing from the module around it.
 *
 * Text and bytes, both ways, for UTF-8 and base64. A sandbox has no `TextDecoder` and no `atob`,
 * so they're written out here.
 */
export function createCodecs() {
  const fromCharCode = String.fromCharCode
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  const VALUES = {}
  for (let index = 0; index < 64; index++) {
    VALUES[ALPHABET[index]] = index
  }
  VALUES["-"] = 62
  VALUES._ = 63

  const toEncoding = (options) => (typeof options === "object" && options !== null ? options.encoding : options)

  // The encoding of a Buffer's text: "utf8" or "base64".
  const parseTextEncoding = (encoding) => {
    const name = encoding === undefined || encoding === null ? "utf8" : String(encoding).toLowerCase()
    if (name === "utf8" || name === "utf-8") {
      return "utf8"
    }
    if (name === "base64") {
      return "base64"
    }
    throw new Error(`Unknown encoding: ${JSON.stringify(encoding)}. Use "utf-8" or "base64".`)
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
        const more =
          first >= 0xf0 && first < 0xf8 ? 3 : first >= 0xe0 && first < 0xf0 ? 2 : first >= 0xc2 && first < 0xe0 ? 1 : -1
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

  return { toEncoding, parseTextEncoding, decodeUtf8, encodeUtf8, encodeBase64, decodeBase64 }
}
