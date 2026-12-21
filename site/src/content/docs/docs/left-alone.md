---
title: When a result is left alone
description: The cases where the model gets the original tool result, untouched.
---

The model gets the original result, untouched, when:

- it is text at or below the size threshold (5,000 tokens by default),
- it is text that is not a JSON object or array (plain text, a stack trace, a single number),
- its schema would not be small enough compared to the data (more than half its size by default),
- the tool failed,
- it is the output of `run_script` itself.

The threshold and the share are the [`threshold` and `maxRatio` options](/docs/options/).

Files are always saved, whatever their size, unless they are images and you set `storeImages` to `false`.

## When shapemode fails

If anything goes wrong inside shapemode, the model also gets the original result. A tool call that succeeded never fails because of it.

:::note
Today the LangChain middleware falls back without telling anyone, even when the file system is down. An `onError` hook is on the [roadmap](/docs/limitations/#roadmap).
:::

## About the threshold

The threshold counts estimated tokens: characters divided by 3. For JSON that is about half the real count, so the default of 5,000 is close to 7,500 real tokens.

Pass your own `estimateTokens` for accurate counts.

The default is 5,000 because of what the [benchmarks](/docs/benchmarks/) showed: just above a lower threshold, the extra model calls cost more than the data they avoid.
