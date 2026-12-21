# shapemode

Give the model the shape of a large tool result, not the data.

> Status: early. It works end to end, but the default sandbox runs scripts inside your own process, with no isolation. Use it to try the library on tools you trust, not in production (see [Sandbox](#sandbox)).

## The problem

When an agent calls a tool, the whole result goes into the model's context. A search that returns 500 rows costs 500 rows of input tokens, even if the model only needed a count.

You pay for those rows again on every following turn.

## How it works

shapemode sits between your tools and the model.

1. A tool returns. If the result is small, the model gets it as usual.
2. If it is a large JSON object or array, shapemode keeps the data aside and gives the model a JSON schema of it, with an id.
3. The model writes a short script against that schema and calls the `run_script` tool.
4. The script runs in a sandbox, reads the data with `get_data(id)`, and only its output goes back to the model.

For 500 invoices, the model receives this (about 430 characters for 23,000 characters of data):

```json
{
  "schema": {
    "type": "array",
    "items": {
      "type": "object",
      "properties": {
        "id": { "type": "string" },
        "status": { "type": "string" },
        "amount": { "type": "integer" }
      },
      "required": ["id", "status", "amount"]
    }
  },
  "id": "0f00f717-3a97-41d3-a5ff-3f1ea7eb358d",
  "hint": "The response was large. Here is a JSON schema representing its shape. To work with the data, call run_script with a script that reads it with get_data(\"0f00f717-3a97-41d3-a5ff-3f1ea7eb358d\")."
}
```

And answers with a script:

```js
const invoices = await get_data("0f00f717-3a97-41d3-a5ff-3f1ea7eb358d")
return invoices.filter((invoice) => invoice.status === "open").length
```

A script can read several results, so the model can join two of them in one call:

```js
const invoices = await get_data("0f00f717-3a97-41d3-a5ff-3f1ea7eb358d")
const customers = await get_data("8a1c22d0-51be-4c0e-9d0a-2f6f0c1b7e11")
const french = new Set(customers.filter((c) => c.country === "FR").map((c) => c.id))
return invoices.filter((invoice) => french.has(invoice.customerId)).length
```

## When a result is left alone

The model gets the original result, untouched, when:

- it is at or below the size threshold (2,000 tokens by default),
- it is not a JSON object or array (plain text, a stack trace, a single number),
- its schema would not be small enough compared to the data (more than half its size by default),
- the tool failed,
- it holds something other than one piece of text, like an image,
- it is the output of `run_script` itself.

If anything goes wrong inside shapemode, the model also gets the original result. A tool call that succeeded never fails because of it.

## Usage with LangChain

```bash
pnpm add shapemode langchain @langchain/core
```

```ts
import { createAgent } from "langchain"
import { shapeModeMiddleware } from "shapemode/langchain"

const agent = createAgent({
  model,
  tools: [searchInvoices, listCustomers],
  middleware: [shapeModeMiddleware()],
})
```

Your tools stay as they are. The middleware looks at what they return and adds the `run_script` tool to the agent.

It handles tools that return text and tools that return a list with a single piece of text, which is what most MCP tools do.

## Options

Every option is optional.

| Option           | Default                | What it does                                                           |
| ---------------- | ---------------------- | ---------------------------------------------------------------------- |
| `threshold`      | `2000`                 | Results at or below this many tokens are returned as they are.         |
| `maxRatio`       | `0.5`                  | The schema is used only if its size is at most this share of the data. |
| `estimateTokens` | text length / 3        | Token counter. Pass your own for accurate counts.                      |
| `toolName`       | `"run_script"`         | Name of the script tool, in case it clashes with one of yours.         |
| `store`          | in memory              | Where large results are kept.                                          |
| `sandbox`        | in process, unsafe     | Runs the scripts. Replace the default before production.               |
| `sandboxLimits`  | `{ timeoutMs: 30000 }` | Limits passed to the sandbox: `timeoutMs` and `memoryBytes`.           |

### Store

The default store keeps results in memory for the life of the process and never frees them. For anything long-running, provide your own:

```ts
import type { Store } from "shapemode"

const store: Store = {
  async set(key, value) {
    await redis.set(key, value, { EX: 3600 })
  },
  async get(key) {
    return (await redis.get(key)) ?? undefined
  },
}
```

`get` resolves to `undefined` when nothing is stored under the key. The model is then told the result may have expired and that it should call the original tool again.

### Sandbox

The default sandbox evaluates scripts in the same process as your agent. It is there so the library works out of the box, and it will be replaced by QuickJS.

It is not a security boundary. A script can read `process.env`, import modules and reach the network. A script stuck in a synchronous loop freezes the process, the timeout only stops shapemode from waiting, and the memory cap is ignored.

Scripts are written by a model that has just read data you may not control, so a tool result can talk the model into writing a harmful one. For anything beyond a trusted setup, provide a real isolate (QuickJS, `isolated-vm`, a separate process):

```ts
import type { Sandbox } from "shapemode"

const sandbox: Sandbox = {
  async run({ code, getData, limits }) {
    // `code` is the body of an async function and must return a JSON value.
    // Expose `get_data(id)` to it (the name is exported as GET_DATA_FUNCTION_NAME):
    // call `getData(id)` and parse the JSON text inside the isolate.
    // Respect `limits.timeoutMs` and `limits.memoryBytes`.
    return { ok: true, json: "42", logs: [] }
  },
}
```

A failing script is reported, not thrown: return `{ ok: false, error: { kind, message }, logs }`. The message goes to the model so it can fix its code.

## Use it without LangChain

The core has no framework dependency.

```ts
import { ShapeMode } from "shapemode"

const shapeMode = new ShapeMode()

// After each tool call:
const outcome = await shapeMode.handleToolResult(toolResultText)
// outcome.content is what the model should receive.
// outcome.shaped says whether it is the schema or the original result,
// and outcome.reason says why when it is the original.

// Create a tool in your framework from shapeMode.runScriptToolDefinition
// (name, description, zod schema), and use this as its handler:
const output = await shapeMode.runScript({ code })
```

Use one `ShapeMode` instance per agent. Both methods must share the same store.

## Why not code mode?

Code mode and programmatic tool calling have the model write code against typed tool signatures. That works well when the API declares what it returns.

Most tools don't. MCP servers and internal APIs often return undocumented JSON. shapemode reads the schema from the result that came back, so it works on tools you don't control.

It also leaves your agent as it is: normal tool calling, plus one tool.

## Limitations

- The default sandbox is not isolated. See [Sandbox](#sandbox) before using it on tools you don't control.
- A large result costs one more model call, since the model has to write a script before it can answer.
- A long string inside JSON (`{ "biography": "…" }`) is described as `"type": "string"`. The model has to fetch it with a script to read it.
- The schema says nothing about values: no counts, no enums, no samples.
- The in-memory store grows until the process stops.

## Roadmap

- [ ] QuickJS sandbox as the default, with a memory cap and a timeout that really stops the script, in place of the in-process one
- [ ] Preview of long strings next to the schema
- [ ] Counts, enums and samples in the schema
- [ ] Store lifetime: expiry, delete, size bound, one scope per conversation. Later, the agent may decide what to keep
- [ ] Options validation
- [ ] Script logs and error line returned to the model
- [ ] `onError` hook: today the LangChain middleware falls back to the original result without telling anyone, even when the store is down
- [ ] Never return a schema that is larger than the original result (possible today with a very low `threshold`, since the hint and id are not counted)
- [ ] Schema built from a sample of very large arrays
- [ ] Reuse of scripts on results with the same shape
- [ ] Script output sent straight to the user, without another model call
- [ ] Benchmark: tokens and round trips, with and without shapemode

## Development

```bash
pnpm install
```

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test:coverage
```

Coverage must stay at 100%.

## License

MIT
