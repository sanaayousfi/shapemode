---
title: Threshold and ratio
description: The two settings that decide whether the model gets a result or its schema.
---

Models count text in tokens, which are pieces of words: a token is about three or four characters. The price of a model call is the number of tokens it reads and writes.

Replacing a result by its schema saves the tokens of the result, but it has a cost of its own: the model makes one more call to write a script.

So it is only worth it in two cases at once:

- **The result is large.** The size above which shapemode acts is the threshold.
- **The schema is much smaller than the data.** The largest share of the data a schema can take is the ratio.

## When a result is left alone

The model gets the original result, untouched, when:

- it is text at or below the size threshold (5,000 tokens by default),
- it is text that is not a JSON object or array (plain text, a stack trace, a single number),
- its schema would not be small enough compared to the data (more than half its size by default),
- the tool failed,
- it is the output of `run_script` itself.

The two are the `threshold` and `maxRatio` [options](/docs/configuration/).

Files are always saved, whatever their size, unless they are images and you set `storeImages` to `false`.

## When shapemode fails

If anything goes wrong inside shapemode, the model also gets the original result. A tool call that succeeded never fails because of it.

:::note
Today the LangChain middleware falls back without telling anyone, even when the file system is down. An `onError` hook is on the [roadmap](/docs/limitations/#roadmap).
:::

## The threshold

The threshold counts estimated tokens: characters divided by 3. For JSON that is about half the real count, so the default of 5,000 is close to 7,500 real tokens.

Pass your own `estimateTokens` for accurate counts.

The default is 5,000 because of what the [benchmarks](/docs/benchmarks/) showed: just above a lower threshold, the extra model calls cost more than the data they avoid.

## The ratio

`maxRatio` is the largest size a schema can have, as a share of the data it describes. Both are counted in characters. The default is 0.5.

A list of 500 objects with the same keys has a schema far below that. Data where every item has different keys can have a schema as large as itself, and the model gets the data.
