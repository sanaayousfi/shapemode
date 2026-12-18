import type { Store } from "./Store.js";

export interface Sandbox {
  run(input: SandboxInput): Promise<SandboxResult>;
}

export type SandboxInput = {
  /** JavaScript function body. `data` is in scope. Must `return` a JSON value. */
  code: string;
  /** The stored tool result, as JSON text. Parsed inside the sandbox. */
  json: string;
  limits: SandboxLimits;
};

export type SandboxLimits = {
  timeoutMs: number;
  memoryBytes: number;
};

export type SandboxResult =
  | { ok: true; json: string; logs: string[] }
  | { ok: false; error: SandboxError; logs: string[] };

export type SandboxError = {
  kind: "syntax" | "runtime" | "timeout" | "memory" | "not_serializable";
  message: string;
  line?: number;
};

export type ShapeModeOptions = {
  /** Where large results are kept. Defaults to an in-memory store. */
  store: Store;

  /** Runs model-written scripts. Defaults to the QuickJS sandbox. */
  sandbox: Sandbox;

  /** Results at or below this many tokens are returned by value. Default 2000. */
  threshold: number;

  /** A ref is used only if it costs at most this share of the data. Default 0.5. */
  maxRatio: number;

  /** Token counter. Default: characters / 3. */
  estimateTokens: (text: string) => number;
};