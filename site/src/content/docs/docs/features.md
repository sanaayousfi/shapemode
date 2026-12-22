---
title: Features
description: What features are, how they work, and how to write your own.
---

Inside a sandbox, a script can compute and nothing else. On its own it could not even read the result it was written for.

To be useful it needs a few ways out: read a file, filter it, ask one of your services. Each one is a door you open on purpose, and you know exactly what goes through it.

In shapemode, such a door is called a feature.

## What they do

A feature is a function a script can call on top of the JavaScript language. It is answered outside the sandbox, so it can do what a script can't, like reading a file or calling one of your services.

Two come with shapemode:

- [`fs`](/docs/file-system/#what-a-script-can-do) reads the tool results and keeps files for later scripts.
- [`jq`](/docs/jq/) filters a JSON file, so that only what the filter keeps enters the sandbox.

## How it works

- **The sandbox gives a script one function per feature.** When the script calls it, the call leaves the sandbox, the feature answers, and the answer goes back to the script.
- **The model learns about a feature from one line.** The `doc` of each feature is added to the description of the script tool.
- **Files go through a gate.** A feature reads and writes files through `context.files`, which applies the rules a script lives by. A feature can't read outside the two folders or write in `tool-results`.
- **Four calls are answered at a time**, yours included. A script waits for the answer, so a slow feature counts against `timeoutMs`.

## Write your own

Describe the function and pass it in the `features` option:

```ts
import { ShapeMode, type Feature } from "shapemode"

const customerOf: Feature = {
  name: "customerOf",
  usage: "customerOf(invoiceId)",
  parameters: [{ name: "invoiceId", type: "string" }],
  answersJson: true,
  global: true,
  doc: "`await customerOf(invoiceId)` gives the customer of an invoice: `{ id, country }`.",
  async run([invoiceId]) {
    return JSON.stringify(await crm.customerOf(invoiceId as string))
  },
}

const shapeMode = new ShapeMode({ features: [customerOf] })
```

- **`doc` is all the model knows about it.**
- **`run` gets the arguments as the script wrote them**: a string, a number, bytes as a `Uint8Array`, `undefined` for anything else. A parameter with `type: "string"` is checked before `run` is called, unless it is `optional` and left out. The others are for `run` to check.
- **It answers with text, bytes or nothing.** With `answersJson`, the text is parsed for the script.
- **An error it throws is the script's to catch**, and its message is shown to the model.
- **`context.signal` aborts when the script is over**, so a feature can stop what it left running.
- **A feature named like a built-in one takes its place**: `jqFeature(new JqRunner(8))` is `jq` with eight filters running at a time instead of four.
