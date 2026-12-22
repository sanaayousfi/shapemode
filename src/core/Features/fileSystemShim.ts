import { createBuffer } from "./Guest/createBuffer.js"
import { createCodecs } from "./Guest/createCodecs.js"
import { createReadStreams } from "./Guest/createReadStreams.js"
import { installFileSystem } from "./Guest/installFileSystem.js"

/**
 * JavaScript for the script's side: a function that takes an object holding the calls on files,
 * and gives the script its `fs` and its `Buffer`. Any sandbox that runs JavaScript can evaluate it as it is.
 *
 * The code is in `Guest/`, as real functions. They never run here: their source is what a sandbox
 * evaluates, which is why each one only uses what is in its own body.
 */
export const FILE_SYSTEM_SHIM: string = `(features) => (${installFileSystem})(features, {
  createCodecs: ${createCodecs},
  createBuffer: ${createBuffer},
  createReadStreams: ${createReadStreams},
})`
