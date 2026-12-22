---
title: Code sandbox
description: What the sandbox does, the scripts it runs, and how to write your own.
---

A sandbox is a closed place to run code you don't trust. The code can compute, but it can't reach what is around it: your files, your network, your environment variables. A browser does this with the JavaScript of every page you open.

shapemode needs one because it runs code written by a model. That model has just read data you may not control, and a tool result can talk it into writing a harmful script.

So a script never runs in your process. It runs in the sandbox, with only what shapemode hands it.

## What it does

The sandbox runs the scripts the model writes, and returns their output or their failure.

## Scripts

A script is JavaScript the model writes to get what it needs from a result. The model passes it to the `run_script` tool, and it runs in the sandbox.

It is the body of an async function, so it can `await` and it ends with a `return`:

```js
const invoices = JSON.parse(await fs.readFile("tool-results/call_1", "utf8"))
return invoices.filter((invoice) => invoice.status === "open").length
```

A script can read several results, so the model can join two of them in one call:

```js
const invoices = JSON.parse(await fs.readFile("tool-results/call_1", "utf8"))
const customers = JSON.parse(await fs.readFile("tool-results/call_2", "utf8"))
const french = new Set(customers.filter((c) => c.country === "FR").map((c) => c.id))
return invoices.filter((invoice) => french.has(invoice.customerId)).length
```

### What a script can call

A script has the JavaScript language, `console`, and the [features](/docs/features/):

- [`fs`](/docs/file-system/#what-a-script-can-do) reads the results and keeps files for later scripts.
- [`jq`](/docs/jq/) filters a large JSON file.
- The features you added.

It has no libraries, no network and no timers.

### What the model gets back

What a script returns decides what the model gets:

| The script returns                   | The model gets                                                      |
| ------------------------------------ | ------------------------------------------------------------------- |
| Text                                 | The text as it is, with no quotes added.                            |
| A number, a list, an object          | The value as JSON.                                                  |
| Nothing                              | What the script printed, or a sentence saying nothing was returned. |
| Bytes, a function, a circular object | A `not_serializable` error.                                         |

Whatever the script printed with `console` follows the output. Neither is truncated: a script that returns or prints a whole result sends it all back to the model.

When a script fails, the model gets the kind of failure, the line of the script and the message, so it can fix its code:

```txt
Script failed (runtime, line 3): cannot read property 'length' of null

Logs:
[log] rows [1,2]
```

| Kind               | What happened                                   | Has a line              |
| ------------------ | ----------------------------------------------- | ----------------------- |
| `syntax`           | The script could not be parsed.                 | yes                     |
| `runtime`          | Something was thrown while the script ran.      | yes, for a thrown error |
| `timeout`          | The script ran longer than `timeoutMs`.         | no                      |
| `memory`           | The script ran out of memory.                   | no                      |
| `not_serializable` | The script returned a value that can't be sent. | no                      |

A thrown value that is not an error has no line either.

## The default

The default is `QuickJSSandbox`. It runs each script in [QuickJS](https://bellard.org/quickjs/), a small JavaScript engine compiled to WebAssembly:

- A script sees the JavaScript language, `console`, `fs`, `Buffer` and `jq`. There is no `process`, no network, no module other than `fs` and no timers.
- Every script gets a new VM, thrown away afterwards. Nothing is shared between two scripts, apart from the files.
- `timeoutMs` (30 seconds by default) stops a script wherever it is, a `while (true) {}` included.
- `memoryBytes` caps the memory of the whole VM. Running out ends the script. The cap is rounded up to 16 MiB, the size of an empty VM, and it never exceeds 512 MiB, which is also what applies when you set no cap.
- A script that awaits something that can never happen is reported right away instead of waiting for the timeout.

To change the limits, build the sandbox yourself:

```ts
import { QuickJSSandbox, ShapeMode } from "shapemode"

const shapeMode = new ShapeMode({
  sandbox: new QuickJSSandbox({ timeoutMs: 5000, memoryBytes: 64 * 1024 * 1024 }),
})
```

The script runs on the same thread as your agent: a script that computes for 10 seconds keeps the event loop busy for 10 seconds. Lower `timeoutMs` if that matters to you.

## Write your own

To run scripts somewhere else (`isolated-vm`, a separate process, a remote service), implement `Sandbox`. It has one method:

```ts
import {
  resolveSandboxLimits,
  sandboxFailures,
  type Sandbox,
  type SandboxInput,
  type SandboxLimits,
  type SandboxResult,
  type FeatureSet,
} from "shapemode"

class MySandbox implements Sandbox {
  private readonly limits: Required<SandboxLimits>

  constructor(limits?: SandboxLimits) {
    // 30 seconds and no memory cap, unless you say otherwise.
    this.limits = resolveSandboxLimits(limits)
  }

  async run({ code }: SandboxInput, features: FeatureSet): Promise<SandboxResult> {
    // `code` is the body of an async function.
    // Give it one function per entry of `features.list`, and answer every call with:
    //   await features.call(feature.name, args)
    // Respect this.limits.timeoutMs and this.limits.memoryBytes.
    return { ok: true, result: "42", logs: [] }
  }
}

const shapeMode = new ShapeMode({ sandbox: new MySandbox({ timeoutMs: 5000 }) })
```

- **`features.call` is where the rules are.** It checks the arguments, keeps paths inside the two folders, keeps `tool-results` read-only and handles encodings. Never give a script the file system itself.
- **Its calls are listed in `features.list`**: `readFile`, `writeFile`, `read` (a range of bytes, behind `createReadStream`), `readdir`, `stat`, `unlink`, `jq`, and the ones you added. A feature marked `global` is a function the script calls by its name; `fs` is yours to build from the others.
- **A failing script is reported, not thrown**: return `{ ok: false, error: { kind, message, line }, logs }`. `sandboxFailures(timeoutMs)` gives the errors every sandbox words the same way: timeout, out of memory, a value that can't be returned.
- **`result`** is what the script returned: a string as it is, anything else as JSON text, `undefined` for nothing.
