# Shape mode

Tool results, passed by reference.

> Status: early work in progress. The API below is the target design, not a published release.

## The problem

When an agent calls a tool, the whole result goes into the model's context. A search that returns 500 rows costs 500 rows of input tokens, even if the model only needed a count.

Most of that data is never used. You still pay for it on every following turn.

## The idea

shapemode wraps your existing tools. When a result is large, the model gets a reference to it and a description of its shape, not the data.

```json
{
  "ref": "ref_a1b2",
  "schema": {
    "type": "array",
    "items": {
      "type": "object",
      "properties": {
        "id": { "type": "string" },
        "status": { "enum": ["open", "closed"] },
        "amount": { "type": "number" }
      }
    }
  },
  "stats": { "length": 500 },
  "sample": [{ "id": "inv_001", "status": "open", "amount": 120 }]
}
```

The model then writes a short script against that shape. shapemode runs it in a sandbox on the stored data and returns only the output.

```js
return data.filter((row) => row.status === "open").length;
```

Small results are returned as usual. shapemode only steps in above a size threshold, so a call never costs more than it did before.

## How it works

Each wrapped tool accepts a `mode`:

- `value`: the full result, like today.
- `ref`: the result is stored and the model receives `{ ref, schema, stats, sample }`.

One extra tool, `deref`, runs a script against a ref. Its `output` argument decides where the result goes:

- `return`: back to the model, as a normal tool result.
- `answer`: straight to the user. The agent loop stops and the model doesn't read the output again.

Scripts are saved per tool and per data shape, so the same question on the same kind of result reuses the script.

## Why not code mode?

Code mode and programmatic tool calling have the model write code against typed tool signatures. That works well when the API declares what it returns.

Most tools don't. MCP servers and internal APIs often return undocumented JSON. shapemode infers the schema from the result that came back, so it works on tools you don't control.

It also leaves your agent as it is. You wrap the two or three tools that return large payloads and keep normal tool calling for everything else.

## Usage (target API)

```ts
import { shapemode } from "shapemode/langchain";

const tools = shapemode([searchInvoices, listCustomers], {
  threshold: 2000, // tokens; smaller results are returned by value
});

const agent = createAgent({ model, tools });
```

The core has no framework dependency:

```ts
import { inferSchema } from "shapemode";

const { schema, truncated } = inferSchema(data, options);
```

## Roadmap

- [ ] Schema inference with stats, enums and samples
- [ ] Ref store with TTL
- [ ] Tool wrapper with `value`, `ref` and automatic mode
- [ ] QuickJS sandbox and `deref`
- [ ] Script store keyed on tool and schema hash
- [ ] `answer` mode with output guards
- [ ] LangChain.js adapter (tool wrapper and middleware)
- [ ] Benchmark: tokens and round trips, with and without shapemode

## Limitations

- A ref costs two model calls where a value costs one. Below the threshold, shapemode stays out of the way.
- Scripts handle one ref at a time for now.
- In `answer` mode the model never sees what the user receives. Guards (non-empty, max size, expected shape) fall back to `return` when they fail.

## License

MIT