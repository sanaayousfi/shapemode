---
title: Scopes
description: How each conversation gets its own files in a shared file system.
---

An agent in production holds many conversations at once, for different users, with one file system behind them all.

What a tool returned to one user must not be readable from the conversation of another. Each conversation needs its own space, closed to the others.

In shapemode, that space is called a scope.

## Why

Files are named after tool call ids, and a script can list a folder. In a file system shared by several conversations, a script of one conversation could read the results of another.

A scope gives each conversation its own files.

## How it works

```ts
const forThisConversation = shapeMode.scope(conversationId)

await forThisConversation.handleToolResult(id, toolResultText)
await forThisConversation.runScript({ code })
```

`shapeMode.scope(conversationId)` is the same shape mode (settings, sandbox, features), working on the files of that scope only. They are kept in `tool-results/<scope>/…` and `scratch/<scope>/…`, and it sees no others.

The model never sees the name of the scope: for a script, the folders are still `tool-results` and `scratch`.

A scope is the name of a directory: no slash, no backslash, no control character.

## With LangChain

The middleware does this for each thread (`configurable.thread_id`). Calls made without a thread id share one set of files, apart from the threads.

This also holds for a `fileSystem` you pass: each thread's files are kept in `tool-results/thread-<id>/…`, or `tool-results/no-thread/…`.

## On its own

Underneath, a scope wraps the file system in a `ScopedFileSystem`, which you can also use directly:

```ts
import { ScopedFileSystem } from "shapemode"

const scoped = new ScopedFileSystem(fileSystem, scope)
```
