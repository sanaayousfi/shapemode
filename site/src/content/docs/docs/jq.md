---
title: Filtering with jq
description: Run a jq filter over a JSON file so that only what it keeps enters the sandbox.
---

[jq](https://jqlang.org) is a small language to query JSON, mostly known as a command-line tool. A jq program is called a filter: one line that says what to keep.

```txt
[.[] | select(.status == "open") | {id, total}]
```

This one reads a list, keeps the items whose status is open, and keeps two keys of each.

To work on a JSON file, a script first has to load it whole into the sandbox, where memory is limited and parsing is slow. A jq filter runs outside the sandbox, on the file itself. The script only receives what the filter kept.

A script can run a filter over a JSON file, in either folder:

```js
const open = await jq(path, '[.[] | select(.status == "open") | {id, total}]')
```

The filter must produce exactly one value, so a stream has to be wrapped in `[ ]`. A filter that fails is reported to the model like any script error.

## How a filter is contained

A filter is contained like a script is:

- Every filter runs in its own worker thread, which is terminated when the filter is done or after 30 seconds. A filter that loops forever is stopped there, and it doesn't block the event loop meanwhile.
- jq is compiled to WebAssembly: a filter can't read your files, your environment variables or the network.
- jq's memory stops at 256 MiB, where the filter fails with an error.
- Four filters run at once at most. A script that starts more gets an error for the extra ones.

## File size

jq needs about ten times the size of a file, so a file above roughly 25 MB can't be filtered. Use [`fs.createReadStream`](/docs/file-system/#large-files) for those.
