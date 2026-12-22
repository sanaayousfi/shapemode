---
title: Other libraries
description: How shapemode compares to other ways of handling large tool results, and when to use them instead.
prev:
  link: /docs/security/
  label: Security
next:
  link: /docs/benchmarks/
  label: Benchmarks
---

shapemode is one of several ways to keep large tool results out of the context window. Some of the others are a better choice for your agent.

## At a glance

|                                      | What the model gets in place of the result | Works on tools that don't declare their output | Runs anywhere |
| ------------------------------------ | ------------------------------------------ | ---------------------------------------------- | ------------- |
| shapemode                            | Its JSON schema and a path                 | yes                                            | yes           |
| Cloudflare Code Mode                 | Nothing: its code calls the tools itself   | partly                                         | no            |
| Programmatic tool calling            | Nothing: its code calls the tools itself   | partly                                         | no            |
| Deep Agents                          | A path and the first lines                 | yes                                            | yes           |
| Sift                                 | Its schema or a sample, and a reference    | yes                                            | yes           |
| Headroom                             | A compressed version of the result         | yes                                            | yes           |
| TOON                                 | The whole result, in fewer tokens          | yes                                            | yes           |

## Cloudflare Code Mode

[Code Mode](https://developers.cloudflare.com/agents/tools/codemode/how-it-works/) turns your tools into a TypeScript API. The model writes code that calls them, in a Cloudflare Worker sandbox, and only what the code returns reaches the model.

**Where it is better**

- It saves model calls, where shapemode adds one. A script can chain ten tool calls without going back to the model.
- The definitions of the tools are no longer sent as tools, which helps an agent with hundreds of them.

**Where it is worse**

- The model writes its code before it sees a result. When a tool doesn't declare what it returns, which is common with MCP servers, the model has to guess the keys.
- It changes how your agent calls tools. With shapemode the agent keeps normal tool calling, plus one tool.
- The sandbox is a Cloudflare Worker.

**Use it when** you run on Cloudflare, your tools declare their outputs, and your agent chains many tool calls per question.

## Anthropic programmatic tool calling

With [programmatic tool calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling), Claude writes code that calls your tools from Anthropic's code execution container. The results go to the code, not to the context.

**Where it is better**

- There is nothing to install or host: it is an option of the API.
- Like Code Mode, it saves model calls on chains of tool calls.

**Where it is worse**

- It only works with Claude, on the Anthropic API.
- The code runs in Anthropic's container, and your tool results go through it.
- The model has the same problem with tools that don't declare what they return.

**Use it when** your agent only runs on Claude and you are fine with the code running at Anthropic.

## Deep Agents

[Deep Agents](https://docs.langchain.com/oss/javascript/deepagents/backends), from LangChain, saves a tool result above 20,000 tokens in a file. The model gets the path and the first 10 lines, then reads the file page by page.

**Where it is better**

- It works on any text, where shapemode only describes JSON objects and arrays.
- It comes with a whole agent: planning, subagents, summaries of old messages.

**Where it is worse**

- To use the data, the model reads it. A question over 5,000 rows costs the tokens of 5,000 rows, a page at a time.
- The model does the counting and the filtering itself, with the mistakes that come with it.

**Use it when** your large results are mostly text (logs, web pages, documents) that the model has to read, not compute on.

## Sift

[Sift](https://github.com/lourencomaciel/sift-gateway) is the closest to shapemode. It is a gateway you put in front of your MCP servers: a large result is saved, the model gets a reference with its schema or a sample item, and it queries the result with Python code.

**Where it is better**

- It works with any MCP client, with no change to the code of your agent. That includes agents you can't change, like Claude Code or Cursor.
- It follows the pages of a paginated tool, and links them together.
- The model writes Python, which has more for data than plain JavaScript.

**Where it is worse**

- It only covers tools that go through MCP. shapemode also handles the tools defined in your own code.
- It is one more service to run next to your agent, in Python. shapemode is a library inside a TypeScript agent.

**Use it when** your tools are all MCP servers, or when you can't change the agent.

## Headroom

[Headroom](https://github.com/headroomlabs-ai/headroom) compresses what goes to the model: tool results, logs, code, retrieved documents. It picks a compressor for each kind of content, keeps the original, and gives the model a tool to get it back. It runs as a proxy in front of the model, or as a Python or TypeScript library.

**Where it is better**

- It covers everything in the context, where shapemode only handles tool results that are JSON or files.
- As a proxy, it needs no change to your agent.
- There is no code to write for the model, so no sandbox.

**Where it is worse**

- The model works from a compressed result. To count or join over all the rows, it has to get the original back, and read it.
- What was dropped is the compressor's choice. With a schema, the model knows exactly what it has not seen.

**Use it when** the cost comes from the whole context (long conversations, code, documents), not from a few large JSON results.

## TOON

[TOON](https://github.com/toon-format/toon) is a format, not a way to run code. It writes JSON in fewer tokens: the keys of a list of objects are written once, then one row per object. Its authors report 30% to 60% fewer tokens on such lists.

**Where it is better**

- There is no sandbox, no extra tool and no extra model call.
- The model sees every value, which it needs when the task is to read the data.

**Where it is worse**

- The cost still grows with the size of the result. Ten times more rows cost ten times more.
- The savings shrink on nested or irregular data.

**Use it when** your results are a few times too large, not a hundred times, or when the model has to read every row.

It also goes well with shapemode: the results below the threshold are still sent whole.

## Without a library

Some of the savings need no library at all. Try these first.

- **Make the tool return less.** A filter, a page size or a list of fields in the tool is the cheapest fix, when the tool is yours.
- **Remove old tool results from the conversation.** A result is paid again at every later model call. Once the model has answered from it, replace it with a short note. Some providers and frameworks can do this for you (context editing in the Anthropic API, a middleware in LangChain). Editing old messages cancels the prompt cache from that point, so do it in batches, not at every turn.
- **Cache the prompt.** With prompt caching, the part of the conversation that doesn't change costs a fraction of its price at the next call.
- **Give the work to a subagent.** It reads the large result in its own context and returns a short answer.

These go well with shapemode, which only acts when the result arrives.

## Doing nothing

shapemode has a cost. It adds a tool description of about 700 tokens to every model call, and one model call to every question on a large result. In our [benchmarks](/docs/benchmarks/), an agent whose results are all small pays 68% to 90% more with shapemode.

**Use nothing when** your tool results fit in the context and cost little.
