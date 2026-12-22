---
title: File system
description: Where files are kept, what a script can do with them, and how to write your own file system.
---

A file system is what keeps files and finds them again by their path. The disk of your computer has one. An S3 bucket or a database table can play the same part.

shapemode needs one because a large result has to be kept somewhere between the moment a tool returns it and the moment a script reads it. The model only holds the path.

It is not your disk. It is a small interface, with an in-memory version to get started, and you choose what is behind it.

## What it does

The file system keeps the files shapemode works with, in two folders:

| Folder         | What it holds                                      | A script can        |
| -------------- | -------------------------------------------------- | ------------------- |
| `tool-results` | What tools returned: large JSON results and files. | read                |
| `scratch`      | Whatever scripts save for later scripts.           | read, write, delete |

A large tool result is saved in `tool-results` under the id of its tool call, and the model gets its [schema](/docs/json-schema/) and its path. A script then reads it from there:

```js
const invoices = JSON.parse(await fs.readFile("tool-results/call_1", "utf8"))
const open = invoices.filter((invoice) => invoice.status === "open")
await fs.writeFile("scratch/reports/open.json", JSON.stringify(open))
return open.length
```

A later script can read `scratch/reports/open.json` without going through the 500 invoices again.

## What a script can do

A script reaches the files through `fs`, one of the [features](/docs/features/) that come with shapemode.

`fs` works as Node's does, with the calls a script needs, all asynchronous:

| Call                                  | What it does                                                          |
| ------------------------------------- | --------------------------------------------------------------------- |
| `fs.readFile(path, encoding?)`        | The content of a file: a `Buffer`, or text when an encoding is given. |
| `fs.writeFile(path, data, encoding?)` | Creates a file in `scratch`, or replaces it. `data` is text or bytes. |
| `fs.createReadStream(path, options?)` | Reads a file in chunks. See [Large files](#large-files).              |
| `fs.readdir(path)`                    | The names in a folder. `/` lists the two top folders.                 |
| `fs.stat(path)`                       | `{ size }`, in bytes.                                                 |
| `fs.unlink(path)`                     | Deletes a file of `scratch`.                                          |

- **Encodings** are `"utf8"` (or `"utf-8"`) and `"base64"`, given as a string or as `{ encoding }`. As in Node, `readFile` without an encoding gives a `Buffer`, and a string is written as UTF-8.
- **`Buffer`** is a `Uint8Array` with `toString(encoding)`, plus `Buffer.from`, `Buffer.concat` and `Buffer.isBuffer`. That is why `JSON.parse(await fs.readFile(path))` works without an encoding. It is not all of Node's `Buffer`.
- **Node's habits** are met: `require("fs")`, `require("fs/promises")` and `fs.promises` all give this same `fs`. The synchronous calls can't exist: `fs.readFileSync` and the others fail with a message that names the call to use instead.
- **Paths** can be written with or without a leading slash, and subfolders are created as needed. A path that leaves the two folders is refused, `..` included, and so is one that holds a backslash or a control character.
- **`tool-results` is read-only**: a script can't change or delete what another script will read.
- **`scratch` has no limit** on the size of a file or on the number of files. Files stay until a script deletes them, and every script on the same file system sees them.

### Errors

A mistake comes back as a script error the model can fix:

```txt
No such file: tool-results/nope.
```

```txt
tool-results is read-only: use scratch instead.
```

```txt
tool-results/call_3 is not UTF-8 text: read it without an encoding, or with "base64".
```

One difference with Node: reading a file that is not text with `"utf8"` is an error, where Node gives unreadable text.

### Large files

A script can't hold a file bigger than its memory. `fs.createReadStream` reads it in chunks, with Node's options:

```js
let lines = 0
for await (const chunk of fs.createReadStream("tool-results/call_3", { encoding: "utf8" })) {
  lines += chunk.split("\n").length - 1
}
return lines
```

| Option          | Default    | What it does                                                              |
| --------------- | ---------- | ------------------------------------------------------------------------- |
| `encoding`      | none       | `"utf8"` or `"base64"` for text chunks. Without it, chunks are `Buffer`s. |
| `start`, `end`  | whole file | The bytes to read, counted from 0. `end` is included.                     |
| `highWaterMark` | `65536`    | The size of a chunk, in bytes.                                            |

- A text chunk never ends in the middle of a character.
- The stream also has `on("data" | "end" | "error" | "close")`, `setEncoding` and `destroy`. It has no `pipe`.
- Text is decoded inside the sandbox, at about 10 MB per second.
- There is no write stream: a file is written in one go.

For a large JSON file, a [jq filter](/docs/jq/) is often simpler than a stream.

## How it works

- **It only stores.** The rules a script lives by (read-only results, the two folders) are applied before the file system is called.
- **A file is bytes.** Text is given as a string for convenience and read back as its UTF-8 bytes.
- **The sandbox holds no files.** `ShapeMode` hands its file system to every script, so a script always works on the files that were saved.
- **Each conversation can have its own files.** See [Scopes](/docs/scopes/).

## The default

The default is `InMemoryFileSystem`. It keeps everything in memory for the life of the process and never frees it.

That is fine to get started. For anything long-running, use another one.

## Write your own

Implement `FileSystem` and pass it as the `fileSystem` option:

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

```ts
const shapeMode = new ShapeMode({ fileSystem })
```

- **Paths are clean when they reach it**: no slash at either end, no `.`, no `..`, no backslash, no control character, and always under `resultsDir` or `writeDir`, as in `tool-results/call_1` or `scratch/reports/open.json`. A path is a literal name: never use it as a pattern (glob, SQL `LIKE`, Redis `KEYS`).
- **Errors say what is wrong, not how to say it.** A missing file, or a call used on the wrong thing, must reject with a `FileSystemError`: `new FileSystemError("ENOENT", path)` for what is not there, `"EISDIR"` for a directory used as a file, `"ENOTDIR"` for a file used as a directory. The model is then told in the same words whatever the file system. Any other error (the store is down) reaches the model with its own message.
- **`writeDir` is optional.** Without it, scripts can only read.
- **`createReadStream` is called once per chunk** a script reads, with the range of that chunk. On S3, that is one ranged request per chunk.
