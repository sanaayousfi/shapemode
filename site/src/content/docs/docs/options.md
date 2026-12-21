---
title: Options
description: Every option of shapemode, with its default.
---

Every option is optional. `new ShapeMode(options)` and `shapeModeMiddleware(options)` take the same ones.

| Option           | Default               | What it does                                                                     |
| ---------------- | --------------------- | -------------------------------------------------------------------------------- |
| `threshold`      | `5000`                | Text results at or below this many tokens are returned as they are.              |
| `maxRatio`       | `0.5`                 | The schema is used only if its size is at most this share of the data.           |
| `estimateTokens` | text length / 3       | Token counter. Pass your own for accurate counts.                                |
| `toolName`       | `"run_script"`        | Name of the script tool, in case it clashes with one of yours.                   |
| `storeImages`    | `true`                | Set it to `false` to leave images in the result, for a model that looks at them. |
| `fileSystem`     | in memory             | Where files are kept: tool results and what scripts write.                       |
| `sandbox`        | QuickJS (WebAssembly) | Runs the scripts, isolated from your process.                                    |

```ts
import { shapeModeMiddleware } from "shapemode/langchain"

const middleware = shapeModeMiddleware({
  threshold: 10_000,
  storeImages: false,
  estimateTokens: (text) => myTokenizer.count(text),
})
```

## Script limits

The limits of a script (`timeoutMs`, `memoryBytes`) are not an option: they are given to the sandbox when it is built, `new QuickJSSandbox(fileSystem, { timeoutMs, memoryBytes })`, and a sandbox is built on the file system `ShapeMode` uses. A sandbox built on another one won't find the results.

:::caution[Not exported yet]
`QuickJSSandbox` and `InMemoryFileSystem` are not exported from the package yet. Until they are, the defaults apply (30 seconds, no memory cap) unless you write your own [sandbox](/docs/sandbox/#write-your-own).
:::

## Related

- [File system](/docs/file-system/): provide your own storage.
- [Sandbox](/docs/sandbox/): what the default sandbox enforces, and how to write another.
- [When a result is left alone](/docs/left-alone/): how `threshold` and `maxRatio` are applied.
