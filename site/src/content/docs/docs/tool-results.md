---
title: Tool results and files
description: What the LangChain middleware handles, text and files, and where each is saved.
---

A tool answers with text, or with a list of pieces (text, images, files), which is what MCP tools do. The middleware handles both.

## Text

Text, and a list holding a single piece of text, is replaced by a schema when it is large JSON. It is saved under the id of the tool call, `tool-results/<tool call id>`.

## Files in a list

Every piece that holds its content is saved and replaced, where it was, by its description: its path, its type and its size. The other pieces stay as they are.

| The tool returned | Saved as                                         |
| ----------------- | ------------------------------------------------ |
| One file          | `tool-results/<tool call id>`                    |
| Several files     | `tool-results/<tool call id>/1`, `/2`, and so on |

Files are always saved, whatever their size, unless they are images and you set [`storeImages`](/docs/options/) to `false`.

## Formats

A file is recognised in LangChain's standard formats (base64 text or bytes) and in the formats of two providers, since a tool written for one provider answers in that provider's format:

- **Anthropic**: `image` and `document` with a `source`.
- **OpenAI**: `image_url`, `file`, and their Responses API forms, holding a `data:` URL.

A piece that only points to a file (a URL, the id of a file kept by a provider) is left alone: there is no content to save.

## What a script can do with a file

A script has no libraries, so it can copy, cut or re-encode an image or a PDF, but it can't look inside one. Text files such as CSV are where files are the most useful today.

See [Files](/docs/files/) for the calls a script has.
