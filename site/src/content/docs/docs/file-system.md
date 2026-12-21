---
title: File system
description: Provide your own storage for tool results and for what scripts write.
---

The default file system keeps everything in memory for the life of the process and never frees it. For anything long-running, provide your own:

```ts
import type { FileSystem } from "shapemode"

const fileSystem: FileSystem = {
  resultsDir: "tool-results",
  writeDir: "scratch",

  async readFile(path) {
    // Resolves to a Uint8Array. Rejects when there is no such file.
  },
  createReadStream(path, { start, end } = {}) {
    // Returns an async iterable of Uint8Array: the bytes from start to end, end included.
  },
  async writeFile(path, content) {
    // content is a string (to store as UTF-8) or a Uint8Array.
  },
  async readdir(path) {
    // The names a directory holds directly, files and directories.
  },
  async stat(path) {
    // { size }, in bytes.
  },
  async unlink(path) {},
}
```

Then pass it as the [`fileSystem` option](/docs/options/).

## What to know when you write one

- **It only stores.** The rules a script lives by (read-only results, the two folders) are applied before it is called.
- **Paths are clean when they reach it**: no slash at either end, no `.`, no `..`, no backslash, no control character, and always under `resultsDir` or `writeDir`, as in `tool-results/call_1` or `scratch/reports/open.json`. A path is a literal name: never use it as a pattern (glob, SQL `LIKE`, Redis `KEYS`).
- **A file is bytes.** Text is given as a string for convenience and read back as its UTF-8 bytes.
- **Errors are yours to word.** A missing file, or a call used on the wrong thing (a directory read as a file), must reject. The message goes to the model as it is, so it should say what is wrong and what to do: `No such file: tool-results/call_1. It may have expired: call the original tool again.`
- **`writeDir` is optional.** Without it, scripts can only read.
- **`createReadStream` is called once per chunk** a script reads, with the range of that chunk. On S3, that is one ranged request per chunk.

## One folder per agent run

To give each agent run its own folder in a shared store (`<run id>/tool-results`, `<run id>/scratch`), keep the two directory names as they are and add the prefix inside your implementation. The paths it receives can't escape it.
