import type { FeatureSet } from "../Features/FeatureSet.js"
import type { SandboxInput, SandboxResult } from "./types.js"

/**
 * What runs the scripts the model writes, away from our process. It holds no file system:
 * the files a script works on come with each run, behind its features.
 *
 * To write your own, this is all there is to implement. `resolveSandboxLimits` and `sandboxFailures`
 * are there to help: they give the limits and the failures the default sandbox uses.
 */
export interface Sandbox {
  /**
   * Runs a script. It gets one function per feature in `features.list`, and every call it makes
   * is answered with `features.call`, which checks the arguments and applies the rules on paths.
   *
   * A failing script is not thrown, it's reported in the result.
   */
  run(input: SandboxInput, features: FeatureSet): Promise<SandboxResult>
}
