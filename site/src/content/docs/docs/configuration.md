---
title: Configuration
description: Every option of shapemode, with its default.
prev:
  link: /docs/langchain/
  label: LangChain
subtitle: shapemode works out of the box, with no configuration. You can override any of its defaults with the options below.
---

| Option | Default | What it does |
| --- | --- | --- |
| `threshold` | `5000` | The size, in tokens, above which a result is replaced by its schema. A text result at or below it goes to the model as it is. |
| `maxRatio` | `0.5` | How small the schema has to be, as a share of the data, for the swap to be worth it. With `0.5`, a schema that is more than half the size of the result is dropped, and the model gets the result. |
| `estimateTokens` | text length / 3 | The function that counts the tokens of a text, used to compare a result with `threshold`. The default is a rough estimate. Pass the tokenizer of your model for exact counts. |
| `toolName` | `"run_script"` | The name of the tool the model calls to run a script. Change it if one of your tools already has that name. |
| `storeImages` | `true` | Whether an image a tool returns is saved like any other file and replaced by its path, type and size. Set it to `false` to leave images in the result, for vision models. |
| `fileSystem` | in memory | Keeps the files: the large tool results, and what scripts write for later scripts. Provide your own to keep them somewhere else. |
| `sandbox` | QuickJS (WebAssembly) | Runs the scripts the model writes, and returns their output or their failure. Provide your own to run them somewhere else. |
| `features` | none | Your own functions for scripts to call, on top of `fs` and `jq`. A feature is answered outside the sandbox, so it can do what a script can't, like calling one of your services. |

```ts
import { shapeModeMiddleware } from "shapemode/langchain"

const middleware = shapeModeMiddleware({
  threshold: 10_000,
  storeImages: false,
  estimateTokens: (text) => myTokenizer.count(text),
})
```

## Related

- [File system](/docs/file-system/): provide your own storage.
- [Code sandbox](/docs/sandbox/): what the default sandbox enforces, and how to write another.
- [Features](/docs/features/): add your own functions for scripts to call.
- [Threshold and ratio](/docs/threshold-and-ratio/): how `threshold` and `maxRatio` are applied.
