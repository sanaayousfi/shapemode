---
title: Sandbox
description: How model-written scripts are isolated from your process, and how to run them somewhere else.
---

Scripts are written by a model that has just read data you may not control, so a tool result can talk the model into writing a harmful one. That is why they never run in your process.

## The default sandbox

The default sandbox runs each script in [QuickJS](https://bellard.org/quickjs/), a small JavaScript engine compiled to WebAssembly:

- A script sees the JavaScript language, `console`, `fs`, `Buffer` and `jq`. There is no `process`, no network, no module other than `fs` and no timers: a script that calls `setTimeout` or `setInterval` fails with a `runtime` error, `'setTimeout' is not defined`, which the model sees and can correct.
- Every script gets a new VM, thrown away afterwards. Nothing is shared between two scripts, apart from the files.
- `timeoutMs` (30 seconds by default) stops a script wherever it is, a `while (true) {}` included. A `try/catch` in the script can't hold it back.
- `memoryBytes` caps the memory of the whole VM. Running out ends the script. The cap is rounded up to 16 MiB, the size of an empty VM, and it never exceeds 512 MiB, which is also what applies when you set no cap. Memory grows in steps, so a script can be stopped a little before the cap.
- A script that awaits something that can never happen is reported right away instead of waiting for the timeout.

What the model gets back from a script is described in [Output and errors](/docs/script-output/).

:::caution[Same thread as your agent]
The script runs on the same thread as your agent: a script that computes for 10 seconds keeps the event loop busy for 10 seconds. Lower `timeoutMs` if that matters to you.
:::

## Write your own

To run scripts somewhere else (`isolated-vm`, a separate process, a remote service), extend `Sandbox`:

```ts
import { Sandbox, type SandboxInput, type SandboxResult } from "shapemode"

class MySandbox extends Sandbox {
  async run({ code }: SandboxInput): Promise<SandboxResult> {
    // `code` is the body of an async function.
    // Give it `fs` and `jq`, and answer every call it makes with:
    //   await this.callFeature("readFile", [path, encoding])
    // Respect this.timeoutMs and this.memoryBytes.
    return { ok: true, result: "42", logs: [] }
  }
}

const sandbox = new MySandbox(fileSystem, { timeoutMs: 5000 })
```

Then pass it as the [`sandbox` option](/docs/options/), with the same `fileSystem`: a sandbox built on another file system won't find the results.

- **`callFeature` is where the rules are**: it checks the arguments, keeps paths inside the two folders, keeps `tool-results` read-only and handles encodings. Never give a script the file system itself.
- **Its calls** are `readFile`, `writeFile`, `read` (a range of bytes, behind `createReadStream`), `readdir`, `stat`, `unlink` and `jq`. It answers with text, with bytes for a file read without an encoding, or with nothing. `readdir`, `stat` and `jq` answer with JSON text to parse for the script.
- **A failing script is reported, not thrown**: return `{ ok: false, error: { kind, message, line }, logs }`. The message goes to the model so it can fix its code, with the line when you know it (the first line of the script is 1). `this.failures` holds the errors every sandbox words the same way: timeout, out of memory, a value that can't be returned.
- **`result`** is what the script returned: a string as it is, anything else as JSON text, `undefined` for nothing.
