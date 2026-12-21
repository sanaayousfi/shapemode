---
title: Introduction
description: What shapemode does, and what the model receives in place of a large tool result.
---

shapemode gives the model the shape of a large tool result, not the data.

:::caution[Status: early]
It works end to end, and scripts run in an isolated QuickJS sandbox with a timeout and a memory cap. The API can still change. See [Limitations and roadmap](/docs/limitations/).
:::

## The problem

When an agent calls a tool, the whole result goes into the model's context. A search that returns 500 rows costs 500 rows of input tokens, even if the model only needed a count.

You pay for those rows again on every following turn.

## How it works

shapemode sits between your tools and the model.

1. A tool returns. If the result is small, the model gets it as usual.
2. If it is a large JSON object or array, shapemode saves it as a file and gives the model a JSON schema of it, with the file's path.
3. If it is a file (an image, a PDF, a CSV), shapemode saves it too and gives the model its path, type and size.
4. The model writes a short script and calls the `run_script` tool.
5. The script runs in a sandbox, reads the file with `fs`, and only its output goes back to the model.

## What the model receives

For 500 invoices, the model receives this (about 500 characters for 23,000 characters of data):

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
  "path": "tool-results/call_1",
  "hint": "The response was large. It was saved as a JSON file, and here is a JSON schema representing its shape. To work with the data, call run_script with a script that reads it with JSON.parse(await fs.readFile(\"tool-results/call_1\", \"utf8\"))."
}
```

And answers with a script:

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

For a file, the model receives its description in place of the bytes:

```json
{
  "path": "tool-results/call_3",
  "mimeType": "text/csv",
  "size": 48213,
  "hint": "The tool returned a file. It was saved, and this is where it is, its type and its size in bytes. To work with it, call run_script with a script that reads it with await fs.readFile(\"tool-results/call_3\"), which gives a Buffer as in Node, or text with the \"utf8\" or \"base64\" encoding."
}
```

## Next

- [Quick start](/docs/quick-start/): add shapemode to an agent, with the framework you use.
- [Core API](/docs/core/): the core has no framework dependency.
- [Benchmarks](/docs/benchmarks/): where shapemode wins and where it loses, measured with a real agent.
