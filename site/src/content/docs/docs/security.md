---
title: Security
description: What a model-written script can and can't reach.
---

A model follows the text it reads, and it can't always tell your instructions from the content it was given. A web page, an email or a support ticket can hold a sentence written to be obeyed. This is called prompt injection.

A tool result is such content. An agent that only talks can be made to say something wrong. An agent that writes and runs code can be made to do something wrong.

shapemode has the model write code, so it is built on the idea that any script may be hostile.

## The risk

A script written after an injection could try to read your secrets, call the network, fill your disk or never stop.

That is why a script never runs in your process, and why it reaches nothing but what shapemode hands it.

## What a script can reach

With the default [sandbox](/docs/sandbox/), a script has the JavaScript language, `console`, `fs`, `Buffer` and `jq`.

It has no `process`, no network, no module other than `fs` and no timers. Every script gets a new VM, thrown away afterwards: nothing is shared between two scripts, apart from the files.

## Files

Every path a script writes goes through a gate before it reaches your [file system](/docs/file-system/):

- A path that leaves the two folders is refused, `..` included, and so is one that holds a backslash or a control character.
- `tool-results` is read-only: a script can't change or delete what another script will read.
- With [scopes](/docs/scopes/), a script only sees the files of its own conversation.

## Limits

- `timeoutMs` (30 seconds by default) stops a script wherever it is, a `while (true) {}` included.
- `memoryBytes` caps the memory of the VM, at 512 MiB when you set no cap.
- A [jq](/docs/jq/) filter runs in its own worker thread, with its own timeout and memory cap.

## What to watch for

- **The features you add.** A feature is answered outside the sandbox, with the rights of your process. A script can call it with any argument, so check what it is given.
- **The event loop.** A script runs on the same thread as your agent: one that computes for 10 seconds keeps it busy for 10 seconds. Lower `timeoutMs` if that matters to you.
- **`scratch` has no limit** on the size of a file or on the number of files.
- **A sandbox you write** is yours to secure. Never give a script the file system itself: answer its calls with `features.call`.

shapemode is early: see [Limitations and roadmap](/docs/limitations/).
