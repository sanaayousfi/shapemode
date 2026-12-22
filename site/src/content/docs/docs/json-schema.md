---
title: JSON Schema
description: What a JSON schema is, why shapemode sends one to the model, and how it is built.
---

JSON Schema is a standard way to describe the shape of JSON data: the keys an object has, the type of each value, what a list holds. A schema is itself written in JSON.

Take this customer:

```json
{ "id": "cus_1", "name": "Ada", "orders": 12 }
```

Its schema says what a customer looks like, without the values:

```json
{
  "type": "object",
  "properties": {
    "id": { "type": "string" },
    "name": { "type": "string" },
    "orders": { "type": "integer" }
  },
  "required": ["id", "name", "orders"]
}
```

A list of 10,000 customers has almost the same schema as a list of one: the size of a schema follows the shape of the data, not its length.

shapemode sends a schema to the model in place of a large result, because a schema is what the model needs to write code against the data. To filter invoices by status, it has to know that the result is a list, that each item has a `status`, and that it is a string. With the schema, the model knows what is in the data. Without it, it would guess the keys, and its script would fail or return the wrong answer.

Models also read JSON Schema well: it is the format the definitions of their tools are written in.

## How it is built

The schema is read from the result that came back. The tool doesn't have to declare what it returns, which is why this works on tools you don't control.

A schema says nothing about the values. To learn which statuses exist, the model writes a first [script](/docs/sandbox/#scripts) that lists them.

## When there is no schema

A schema is only used when it helps:

- The result has to be a JSON object or array. Plain text or a single number has no shape worth describing.
- The schema has to be small enough compared to the data: at most half its size by default (`maxRatio`). Data where every item has different keys can have a schema as large as itself.

In both cases the model gets the original result. See [Threshold and ratio](/docs/threshold-and-ratio/).
