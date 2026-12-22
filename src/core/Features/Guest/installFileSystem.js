/**
 * Guest code: it runs inside the sandbox, not here. It's sent there as text, so it can't use anything
 * from outside its own body: no import, nothing from the module around it. The other parts of the guest
 * are handed to it.
 *
 * Gives the script its `fs`, its `Buffer` and its `require`, built on the features of the sandbox.
 *
 * Models know Node's `fs` by heart, so a script gets the same calls, with the same arguments and the same
 * answers. `require("fs")` and `fs.promises` give this same object. The synchronous calls can't exist,
 * the answer comes later: they throw a message that names the call to use instead.
 *
 * Bytes cross as an `ArrayBuffer`, in both directions, and that's all a sandbox has to carry.
 * Text is decoded here, in the script's own memory, when it comes from a `Buffer`.
 *
 * None of these is an async function, on purpose: a failure has to reach the script as the sandbox made it.
 * Going through one more function would put that function in the error's stack, in place of the line
 * of the script that made the call.
 */
export function installFileSystem(features, { createCodecs, createBuffer, createReadStreams }) {
  const Raw = ArrayBuffer
  const isView = ArrayBuffer.isView
  const then = Promise.prototype.then

  const codecs = createCodecs()
  const { toEncoding } = codecs
  const Buffer = createBuffer(codecs)
  const createReadStream = createReadStreams(features, Buffer, codecs)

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
    fs[`${name}Sync`] = () => {
      throw new Error(`fs.${name}Sync is not available: use await fs.${name} instead.`)
    }
  }
  fs.createReadStream = createReadStream
  fs.promises = fs
  globalThis.fs = fs
  globalThis.Buffer = Buffer
  globalThis.require = (name) => {
    if (/^(node:)?fs(\/promises)?$/.test(name)) {
      return fs
    }
    throw new Error(`Module "${name}" is not available: a script only has fs.`)
  }
}
