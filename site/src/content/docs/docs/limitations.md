---
title: Limitations and roadmap
description: What shapemode does not do today, and what is planned.
---

## Limitations

- A running script blocks the event loop until it finishes or hits its timeout. See [Code sandbox](/docs/sandbox/).
- A large result costs one more model call, since the model has to write a script before it can answer.
- A long string inside JSON (`{ "biography": "…" }`) is described as `"type": "string"`. The model has to fetch it with a script to read it.
- The schema says nothing about values: no counts, no enums, no samples.
- The in-memory file system grows until the process stops.
- A script has no libraries: it can't parse a PDF or decode an image.
- A stored image is no longer seen by a model that looks at images, unless `storeImages` is `false`.
- Files are written in one go: there is no write stream.

## Roadmap

### Done

- QuickJS sandbox as the default, with a memory cap and a timeout that really stops the script, in place of the in-process one
- A file system for scripts: results in `tool-results`, their own files in `scratch`
- Files returned by tools (images, PDF, CSV) saved as bytes, with their path, type and size given to the model
- Node-like `fs`: encodings, `Buffer`, `createReadStream` for files too large to load
- Files in the formats of Anthropic and OpenAI, read by code shared between adapters
- Script logs and error line returned to the model
- Adapters for the Vercel AI SDK, the OpenAI SDK and Agents SDK, the Anthropic SDK and Claude Agent SDK, AWS Bedrock and Bedrock Agents, in alpha

### Planned

- Preview of long strings next to the schema
- Counts, enums and samples in the schema
- Take these adapters out of alpha: an integration test against the real API for each, the examples run, the peer dependency ranges checked
- File lifetime: expiry, size bound, one scope per conversation. Later, the agent may decide what to keep
- Options validation
- `onError` hook: today the LangChain middleware falls back to the original result without telling anyone, even when the file system is down
- Never return a schema that is larger than the original result (possible today with a very low `threshold`, since the hint and id are not counted)
- Schema built from a sample of very large arrays
- Reuse of scripts on results with the same shape
- Script output sent straight to the user, without another model call
