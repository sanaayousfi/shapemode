---
title: Files
description: The two folders a script works in, the fs calls it has, and how to read a file too large to load.
---

A script works on files. They are kept by the [file system](/docs/file-system/) you configured, memory by default: a script never touches your disk.

## The two folders

| Folder         | What it holds                                      | A script can        |
| -------------- | -------------------------------------------------- | ------------------- |
| `tool-results` | What tools returned: large JSON results and files. | read                |
| `scratch`      | Whatever scripts save for later scripts.           | read, write, delete |

```js
const invoices = JSON.parse(await fs.readFile("tool-results/call_1", "utf8"))
const open = invoices.filter((invoice) => invoice.status === "open")
await fs.writeFile("scratch/reports/open.json", JSON.stringify(open))
return open.length
```

A later script can read `scratch/reports/open.json` without going through the 500 invoices again.

## The `fs` calls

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

## Errors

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

## Large files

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
