---
title: Tool results
description: What happens to the text a tool returns, and where it is saved.
---

A tool answers with text, or with a list of pieces (text, images, files), which is what MCP tools do.

## Text

Text is replaced by its [JSON schema](/docs/json-schema/) when it is large JSON. It is saved under the id of the tool call, `tool-results/<tool call id>`.

Any other text goes to the model as it is. See [Threshold and ratio](/docs/threshold-and-ratio/).

## Lists of pieces

A list holding a single piece of text is handled like text.

In a longer list, every piece that is a file is saved and replaced by its description. See [Files](/docs/files/). The other pieces stay as they are.
