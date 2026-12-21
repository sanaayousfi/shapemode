---
title: Output and errors
description: What the model gets back from a script, depending on what it returns, prints or throws.
---

A script is the body of an async function. What it returns decides what the model gets:

| The script returns                   | The model gets                                                      |
| ------------------------------------ | ------------------------------------------------------------------- |
| Text                                 | The text as it is, with no quotes added.                            |
| A number, a list, an object          | The value as JSON.                                                  |
| Nothing                              | What the script printed, or a sentence saying nothing was returned. |
| Bytes, a function, a circular object | A `not_serializable` error.                                         |

Whatever the script printed with `console` follows the output.

## When a script fails

The model gets the kind of failure, the line of the script and the message:

```txt
Script failed (runtime, line 3): cannot read property 'length' of null

Logs:
[log] rows [1,2]
```

| Kind               | What happened                                   | Has a line              |
| ------------------ | ----------------------------------------------- | ----------------------- |
| `syntax`           | The script could not be parsed.                 | yes                     |
| `runtime`          | Something was thrown while the script ran.      | yes, for a thrown error |
| `timeout`          | The script ran longer than `timeoutMs`.         | no                      |
| `memory`           | The script ran out of memory.                   | no                      |
| `not_serializable` | The script returned a value that can't be sent. | no                      |

A thrown value that is not an error has no line either.

:::caution
Logs are not truncated: a script that prints a whole result sends it all back to the model.
:::

The limits behind `timeout` and `memory` are described in [Sandbox](/docs/sandbox/).
