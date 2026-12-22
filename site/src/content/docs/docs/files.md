---
title: Files
description: What happens to the files a tool returns, such as images, PDFs and CSVs.
---

A tool doesn't always answer with text. One that takes a screenshot returns an image, one that exports a report returns a PDF or a CSV.

A file travels inside the tool result as base64 text, which is a third larger than the file. A CSV of 1 MB is more than a million characters in the conversation, and the model can do little with them.

So shapemode takes the file out of the result, saves it, and tells the model where it is. The model then works on it with a script.

## What the model receives

A tool can return files: an image, a PDF, a CSV. Each one is saved and replaced, where it was, by its description:

```json
{
  "path": "tool-results/call_3",
  "mimeType": "text/csv",
  "size": 48213,
  "hint": "The tool returned a file. It was saved, and this is where it is, its type and its size in bytes. To work with it, call run_script with a script that reads it with await fs.readFile(\"tool-results/call_3\"), which gives a Buffer as in Node, or text with the \"utf8\" or \"base64\" encoding."
}
```

A file has no schema. The description says where it is, what it is and how big it is.

## Where they are saved

| The tool returned | Saved as                                         |
| ----------------- | ------------------------------------------------ |
| One file          | `tool-results/<tool call id>`                    |
| Several files     | `tool-results/<tool call id>/1`, `/2`, and so on |

Files are always saved, whatever their size, unless they are images and you set [`storeImages`](/docs/configuration/) to `false`.

## Formats

A file is recognised in LangChain's standard formats (base64 text or bytes) and in the formats of two providers, since a tool written for one provider answers in that provider's format:

- **Anthropic**: `image` and `document` with a `source`.
- **OpenAI**: `image_url`, `file`, and their Responses API forms, holding a `data:` URL.

A piece that only points to a file (a URL, the id of a file kept by a provider) is left alone: there is no content to save.

## What a script can do with one

A script has no libraries, so it can copy, cut or re-encode an image or a PDF, but it can't look inside one. Text files such as CSV are where files are the most useful today.

See [File system](/docs/file-system/#what-a-script-can-do) for the calls a script has.
