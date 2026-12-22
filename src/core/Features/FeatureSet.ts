import type { AccessGate } from "../FileSystem/AccessGate.js"
import type { Feature } from "./Feature.js"
import { FILE_FEATURES } from "./fileFeatures.js"
import { jqFeature } from "./jqFeature.js"

/**
 * The features a script can call, which are what it reaches outside its sandbox: the calls on its files,
 * `jq`, and the ones you add. `ShapeMode` builds the set on the gate of its file system and hands it
 * to the sandbox with every script, so a sandbox holds no file system of its own: a script always works
 * on the files `ShapeMode` saved.
 *
 * A sandbox gives a script one function per feature in `list`, and answers every call with `call`.
 * It never gives it the file system itself: the rules on files are in the gate, `files`, which features go through.
 */
export class FeatureSet {
  /**
   * Every feature a script has. One given under the name of a built-in one takes its place.
   */
  public readonly list: readonly Feature[]

  /**
   * The files of the script, behind their gate: the rules on paths are applied there.
   */
  public readonly files: AccessGate

  public constructor(files: AccessGate, features: readonly Feature[] = []) {
    this.files = files
    const byName = new Map([...FILE_FEATURES, jqFeature(), ...features].map((feature) => [feature.name, feature]))
    this.list = [...byName.values()]
  }

  /**
   * Makes one of the calls a script has, and resolves to what to give back to the script:
   * text, bytes, or `undefined` when the call has nothing to say.
   *
   * The arguments are given as the script wrote them, whatever they are, and they're checked here.
   * A sandbox brings over strings as strings, numbers as numbers and bytes as a `Uint8Array`.
   *
   * `limits` is for what a call runs outside the sandbox (a jq filter): `signal` tells when the run is over,
   * and it stops then, `timeoutMs` is how long it can take at most.
   */
  public async call(
    name: string,
    args: unknown[],
    limits: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<string | Uint8Array | undefined> {
    const feature = this.list.find((known) => known.name === name)
    if (feature === undefined) {
      throw new Error(`A script has no ${name} call.`)
    }

    feature.parameters.forEach(({ name: parameter, type, optional }, index) => {
      const given = args[index]
      const leftOut = optional === true && given === undefined
      if (type === "string" && !leftOut && typeof given !== "string") {
        throw new Error(`${feature.usage}: ${parameter} must be a string.`)
      }
    })
    return feature.run(args, { files: this.files, ...limits })
  }
}
