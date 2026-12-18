import type { Sandbox, SandboxInput, SandboxResult } from "./types.js";

export class InProcessSandbox implements Sandbox {
    public run(input: SandboxInput): Promise<SandboxResult> {
        const { code, json, limits } = input
        throw new Error("Not implemented yet")
    }

}