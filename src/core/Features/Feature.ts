import type { AccessGate } from "../FileSystem/AccessGate.js"

/**
 * What a feature works with when a script calls it.
 */
export type FeatureContext = {
  /** The files of the script, behind their gate, which applies the rules on paths. This is the only way to them. */
  files: AccessGate

  /** Aborts when the script is over: what a feature left running outside the sandbox stops then. */
  signal?: AbortSignal

  /** How long the script has in all, which is the most a feature can take. */
  timeoutMs?: number
}

/**
 * What a feature answers a call with: text, bytes, or nothing.
 */
export type FeatureAnswer = Promise<string | Uint8Array | undefined>

/**
 * One argument of a feature.
 */
export type FeatureParameter = {
  /** Its name, for the message the model reads when it gets it wrong: `path must be a string`. */
  name: string

  /**
   * With `"string"`, the argument has to be a string: it's checked before `run`, which can rely on it.
   * Without a type, anything goes, and it's for `run` to check.
   */
  type?: "string"

  /** True for an argument a script can leave out. */
  optional?: boolean
}

/**
 * Something a script can call on top of the JavaScript language: a call on its files, `jq`,
 * or one you add. A feature is answered outside the sandbox, so it can do what a script can't.
 *
 * Everything about a feature is here: how it's called, what it does, and what the model is told about it.
 */
export type Feature = {
  /** The name the sandbox knows it by. For a global feature, it's also the name of the function in a script. */
  name: string

  /** How it's called, for the message the model reads when it gets the arguments wrong: `jq(path, filter)`. */
  usage: string

  /**
   * The arguments it takes, in order. What a script gives after them is ignored, and never leaves the sandbox.
   */
  parameters: readonly FeatureParameter[]

  /** Whether the answer is JSON text, to parse for the script, or something to hand over as it is. */
  answersJson: boolean

  /** True for a function a script calls by its name, like `jq`. The calls of `fs` are not: the sandbox builds `fs` from them. */
  global?: boolean

  /** One line for the description of the script tool: this is all the model knows about the feature. */
  doc?: string

  /**
   * Answers a call. The arguments are given as the script wrote them: a string, a number, bytes
   * as a `Uint8Array`, or `undefined` for anything else. A rejection is an error the script can catch,
   * and its message is shown to the model.
   */
  run(args: unknown[], context: FeatureContext): FeatureAnswer
}
