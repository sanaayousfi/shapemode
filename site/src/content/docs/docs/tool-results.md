---
title: Tool results
description: What happens to the text a tool returns, and where it is saved.
---

An agent is a model that can call tools: search a database, call an API, read a page. Each call has a result, which is sent back to the model so that it can decide what to do next.

The result becomes part of the conversation. The model reads it again at every later call, and you pay for it each time. A search that returns 500 rows costs 500 rows at every step that follows.

The model rarely needs the 500 rows. It needs a count, three of them, or the ones that match another list.

shapemode sits between the tool and the model: it decides what the model gets in place of a large result.

A tool answers with text, or with a list of pieces (text, images, files), which is what MCP tools do.

## Text

Text is replaced by its [JSON schema](/docs/json-schema/) when it is large JSON. It is saved under the id of the tool call, `tool-results/<tool call id>`.

Any other text goes to the model as it is. See [Threshold and ratio](/docs/threshold-and-ratio/).

## Lists of pieces

A list holding a single piece of text is handled like text.

In a longer list, every piece that is a file is saved and replaced by its description. See [Files](/docs/files/). The other pieces stay as they are.
