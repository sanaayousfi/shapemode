---
title: Core API
description: The ShapeMode class, to plug shapemode into any agent framework.
prev:
  link: /docs/recipes/
  label: Recipes
---

The core has no framework dependency. Every [framework adapter](/docs/quick-start/) is built on it, and so is anything you write for another framework.

```bash
pnpm add shapemode
```

```ts
import { ShapeMode } from "shapemode"

const shapeMode = new ShapeMode()

// After each tool call that returns text. The id names the file: a tool call id does well.
const outcome = await shapeMode.handleToolResult(id, toolResultText)
// When outcome.stored is true, outcome.content is what the model should receive in place of the result.
// Otherwise, give the model the result as it is: outcome.reason says why it was left alone.

// After each tool call that returns a file:
const stored = await shapeMode.handleToolFile(id, { data: bytes, mimeType: "application/pdf" })
// When stored.stored is true, stored.content is what the model should receive in place of the file.
// Otherwise, give the model the file as the tool returned it.

// Create a tool in your framework from shapeMode.runScriptToolDefinition
// (name, description, zod schema), and use this as its handler:
const output = await shapeMode.runScript({ code })
```

Use one `ShapeMode` instance per agent: the three methods must be called on the same instance.

`new ShapeMode(options)` takes the [options](/docs/configuration/), all optional.

## `handleToolResult`

It always resolves. When the result was stored, `content` is the text to give to the model in its place.

| `stored` | `reason`              | What happened                                                                        |
| -------- | --------------------- | ------------------------------------------------------------------------------------ |
| `true`   |                       | The result was stored. The outcome has `content`, `id`, `path` and `schema`.         |
| `false`  | `below_threshold`     | The result was small enough to be returned as it is.                                 |
| `false`  | `not_object_or_array` | The result is not a JSON object or array.                                            |
| `false`  | `schema_too_large`    | The schema would not have saved enough.                                              |
| `false`  | `error`               | Something failed. The outcome has the `error`. Give the model the original result.   |

## `handleToolFile`

A file is `{ data, mimeType }`: `data` is a `Uint8Array`, and `mimeType` says what it is, when the tool told you.

| `stored` | `reason` | What happened                                                                       |
| -------- | -------- | ----------------------------------------------------------------------------------- |
| `true`   |          | The file was saved. The outcome has `content`, `id`, `path`, `size` and `mimeType`. |
| `false`  | `image`  | The file is an image, and images are left in the result (`storeImages` is `false`). |
| `false`  | `error`  | Something failed. The outcome has the `error`. Keep the file where it was.          |

## `runScriptToolDefinition`

It holds how the script tool is presented to the model: its `name`, the `description` the model reads, and the zod `schema` of its input, `{ code: string }`. There is no handler in it. Build a tool in your framework from it, with `shapeMode.runScript` as the handler.

`runScript({ code })` resolves to the text to give to the model: the output of the script, or its failure. See [Code sandbox](/docs/sandbox/#what-the-model-gets-back).
