---
title: JSON Schema
description: What the model receives in place of a large result, and how it is built.
---

## What the model receives

When a tool returns a large JSON result, the model gets a description of it in place of the data. For 500 invoices, it receives this (about 500 characters for 23,000 characters of data):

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

- **`schema`** is a JSON schema of the result: its keys and their types.
- **`path`** is where the result was saved.
- **`hint`** tells the model what to do next, with the exact call that reads the file.

## How it is built

The schema is read from the result that came back. The tool doesn't have to declare what it returns, which is why this works on tools you don't control.

The size of a schema follows the shape of the data, not its length: 500 invoices and 50,000 invoices have the same schema.

A schema says nothing about the values. To learn which statuses exist, the model writes a first [script](/docs/sandbox/#scripts) that lists them.

## When there is no schema

A schema is only used when it helps:

- The result has to be a JSON object or array. Plain text or a single number has no shape worth describing.
- The schema has to be small enough compared to the data: at most half its size by default (`maxRatio`). Data where every item has different keys can have a schema as large as itself.

In both cases the model gets the original result. See [Threshold and ratio](/docs/threshold-and-ratio/).
