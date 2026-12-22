# shapemode

Give the model the shape of a large tool result, not the data.

> Status: early. It works end to end, and scripts run in an isolated QuickJS sandbox with a timeout and a memory cap (see [Sandbox](#sandbox)).

## The problem

When an agent calls a tool, the whole result goes into the model's context. A search that returns 500 rows costs 500 rows of input tokens, even if the model only needed a count.

You pay for those rows again on every following turn.

## How it works

shapemode sits between your tools and the model.

1. A tool returns. If the result is small, the model gets it as usual.
2. If it is a large JSON object or array, shapemode saves it as a file and gives the model a JSON schema of it, with the file's path.
3. If it is a file (an image, a PDF, a CSV), shapemode saves it too and gives the model its path, type and size.
4. The model writes a short script and calls the `run_script` tool.
5. The script runs in a sandbox, reads the file with `fs`, and only its output goes back to the model.

For 500 invoices, the model receives this (about 500 characters for 23,000 characters of data):

```json
{
  "schema": {
    "type": "array",
    "items": {
      "type": "object",
      "properties": {
        "id": { "type": "string" },
        "status": { "type": "string" },
        "amount": { "type": "integer" }
      },
      "required": ["id", "status", "amount"]
    }
  },
  "path": "tool-results/call_1",
  "hint": "The response was large. It was saved as a JSON file, and here is a JSON schema representing its shape. To work with the data, call run_script with a script that reads it with JSON.parse(await fs.readFile(\"tool-results/call_1\", \"utf8\"))."
}
```

And answers with a script:

```js
const invoices = JSON.parse(await fs.readFile("tool-results/call_1", "utf8"))
return invoices.filter((invoice) => invoice.status === "open").length
```

A script can read several results, so the model can join two of them in one call:

```js
const invoices = JSON.parse(await fs.readFile("tool-results/call_1", "utf8"))
const customers = JSON.parse(await fs.readFile("tool-results/call_2", "utf8"))
const french = new Set(customers.filter((c) => c.country === "FR").map((c) => c.id))
return invoices.filter((invoice) => french.has(invoice.customerId)).length
```

For a file, the model receives its description in place of the bytes:

```json
{
  "path": "tool-results/call_3",
  "mimeType": "text/csv",
  "size": 48213,
  "hint": "The tool returned a file. It was saved, and this is where it is, its type and its size in bytes. To work with it, call run_script with a script that reads it with await fs.readFile(\"tool-results/call_3\"), which gives a Buffer as in Node, or text with the \"utf8\" or \"base64\" encoding."
}
```

## Measured with a real agent

The same LangChain agent answered the same questions twice, once as it is and once with the middleware, on two models. Every answer is checked against a value computed from the data. Each cell reads "without → with shapemode".

The cases were chosen to show where shapemode loses as well as where it wins.

![Cost change with shapemode, per case: 73% to 93% cheaper from 300 rows up, 10% to 90% more expensive on small results and on data that must be read whole](docs/benchmark-cost-change.svg)

Without shapemode the cost of a question grows with the data. With shapemode it stays about the same:

![Cost of one question by data size: without shapemode it grows from 3 cents at 30 orders to 61 cents at 1,000, with shapemode it stays at about 5 cents](docs/benchmark-cost-by-size.svg)

### claude-opus-5-5

| Case                                                        | Right, without | Right, with | Input tokens            | Output tokens        | Cost                     | Time                   |
| ----------------------------------------------------------- | -------------- | ----------- | ----------------------- | -------------------- | ------------------------ | ---------------------- |
| Look one order up, 30 orders                                | 1/1            | 1/1         | 4,797 → 4,781 (-0%)     | 199 → 374 (+88%)     | $0.0232 → $0.0266 (+15%) | 2.9 s → 4.9 s (+66%)   |
| Add a column up, 30 orders                                  | 1/1            | 1/1         | 4,831 → 8,263 (+71%)    | 562 → 818 (+46%)     | $0.0306 → $0.0494 (+62%) | 5.8 s → 8.7 s (+51%)   |
| Look one order up, 300 orders                               | 1/1            | 1/1         | 40,229 → 4,767 (-88%)   | 179 → 362 (+102%)    | $0.1645 → $0.0263 (-84%) | 4.4 s → 4.7 s (+8%)    |
| Count rows, 300 orders                                      | 1/1            | 1/1         | 40,237 → 7,147 (-82%)   | 1,135 → 783 (-31%)   | $0.1836 → $0.0442 (-76%) | 9.8 s → 8.7 s (-12%)   |
| Add a column up, 300 orders                                 | 1/1            | 1/1         | 40,263 → 7,821 (-81%)   | 1,654 → 919 (-44%)   | $0.1941 → $0.0497 (-74%) | 13.3 s → 10.1 s (-24%) |
| Add a column up, 1,000 orders                               | 1/1            | 1/1         | 130,751 → 8,137 (-94%)  | 4,476 → 924 (-79%)   | $0.6125 → $0.0510 (-92%) | 32.0 s → 9.7 s (-70%)  |
| A tool with a small result                                  | 1/1            | 1/1         | 1,138 → 2,516 (+121%)   | 141 → 116 (-18%)     | $0.0074 → $0.0124 (+68%) | 2.1 s → 2.0 s (-2%)    |
| Add a column up, 300 orders that are not uniform            | 1/1            | 1/1         | 40,633 → 8,128 (-80%)   | 1,658 → 1,008 (-39%) | $0.1957 → $0.0527 (-73%) | 13.2 s → 10.6 s (-19%) |
| Judge every review, 80 reviews                              | 1/1            | 1/1         | 7,790 → 14,120 (+81%)   | 753 → 891 (+18%)     | $0.0462 → $0.0743 (+61%) | 7.1 s → 9.5 s (+32%)   |
| Filter, then judge, 400 reviews                             | 1/1            | 1/1         | 34,678 → 6,912 (-80%)   | 710 → 478 (-33%)     | $0.1529 → $0.0372 (-76%) | 6.9 s → 5.5 s (-20%)   |
| Three questions in one conversation, 300 orders, caching on | 3/3            | 3/3         | 121,153 → 17,953 (-85%) | 3,714 → 1,364 (-63%) | $0.2971 → $0.0464 (-84%) | 31.7 s → 15.4 s (-51%) |

### claude-sonnet-5-5

| Case                                                        | Right, without | Right, with | Input tokens            | Output tokens        | Cost                     | Time                   |
| ----------------------------------------------------------- | -------------- | ----------- | ----------------------- | -------------------- | ------------------------ | ---------------------- |
| Look one order up, 30 orders                                | 1/1            | 1/1         | 4,797 → 4,619 (-4%)     | 56 → 224 (+300%)     | $0.0102 → $0.0115 (+13%) | 2.2 s → 4.1 s (+86%)   |
| Add a column up, 30 orders                                  | 1/1            | 1/1         | 4,831 → 7,392 (+53%)    | 572 → 528 (-8%)      | $0.0154 → $0.0201 (+30%) | 4.9 s → 6.5 s (+33%)   |
| Look one order up, 300 orders                               | 1/1            | 1/1         | 40,229 → 4,630 (-88%)   | 108 → 219 (+103%)    | $0.0815 → $0.0115 (-86%) | 3.8 s → 4.3 s (+13%)   |
| Count rows, 300 orders                                      | 1/1            | 1/1         | 40,237 → 7,026 (-83%)   | 610 → 597 (-2%)      | $0.0866 → $0.0200 (-77%) | 6.3 s → 7.8 s (+24%)   |
| Add a column up, 300 orders                                 | 1/1            | 1/1         | 40,263 → 7,384 (-82%)   | 1,716 → 550 (-68%)   | $0.0977 → $0.0203 (-79%) | 10.9 s → 7.0 s (-35%)  |
| Add a column up, 1,000 orders                               | 0/1            | 1/1         | 130,751 → 7,641 (-94%)  | 4,982 → 802 (-84%)   | $0.3113 → $0.0233 (-93%) | 28.7 s → 8.3 s (-71%)  |
| A tool with a small result                                  | 1/1            | 1/1         | 1,138 → 2,516 (+121%)   | 79 → 79 (0%)         | $0.0031 → $0.0058 (+90%) | 1.5 s → 1.7 s (+10%)   |
| Add a column up, 300 orders that are not uniform            | 1/1            | 1/1         | 40,633 → 8,619 (-79%)   | 2,099 → 769 (-63%)   | $0.1023 → $0.0249 (-76%) | 12.6 s → 9.4 s (-25%)  |
| Judge every review, 80 reviews                              | 1/1            | 1/1         | 7,790 → 8,151 (+5%)     | 537 → 681 (+27%)     | $0.0209 → $0.0231 (+10%) | 4.3 s → 6.7 s (+55%)   |
| Filter, then judge, 400 reviews                             | 1/1            | 1/1         | 34,678 → 6,841 (-80%)   | 719 → 570 (-21%)     | $0.0765 → $0.0194 (-75%) | 5.6 s → 6.0 s (+7%)    |
| Three questions in one conversation, 300 orders, caching on | 3/3            | 3/3         | 120,775 → 16,790 (-86%) | 2,820 → 1,077 (-62%) | $0.1389 → $0.0194 (-86%) | 20.0 s → 15.6 s (-22%) |

### What the figures say

Where shapemode wins:

- **From a few hundred rows up.** With 300 orders the cost drops by 73% to 86%, with 1,000 orders by 92% to 93%, whatever the question.
- **Filter, then judge.** To count the negative reviews of one product among 400, the agent filters with a script and reads only the 44 that are left: 75% to 76% cheaper.
- **Long conversations, even with prompt caching on.** Three questions in a row cost 84% to 86% less.
- **Data that is not uniform.** Statuses spelled three ways and totals in two formats did not cause a wrong answer.
- **Quality on large data.** Without shapemode, Sonnet added 1,000 orders up wrong. Every answer with shapemode was right.

Where shapemode loses:

- **Just above a threshold of 2,000.** With 30 orders (about 4,000 tokens) it costs 13% to 62% more and takes longer: the extra model calls cost more than the data they avoid.
- **Tools with small results.** The `run_script` description adds about 700 input tokens to every model call. An agent whose results are all small pays 68% to 90% more per question, for nothing.
- **Data that has to be read whole.** To count the negative reviews among 80, the model reads every review anyway and pays for the detour: 10% to 61% more.
- **Time on small questions.** A lookup is slower with shapemode at every size, because of the extra model call.

Output tokens include the model's thinking. They go down when the question needs computing (the model writes a short script instead of reasoning through the rows) and up when it only needs reading one value, where a script and a tool call cost more than the answer.

The default threshold was 2,000 tokens when these figures were measured, and the benchmark still uses that value. It is 5,000 now, because of the 30-order case: results of that size are left alone by default. The threshold counts estimated tokens (characters divided by 3), which is about half the real count for JSON like this, so 5,000 is close to 7,500 real tokens.

Limits of these figures: one run per case, so times are indicative; the data is generated; cost is what each model call reported, at list prices.

To get these figures yourself, see [Development](#development).

## When a result is left alone

The model gets the original result, untouched, when:

- it is text at or below the size threshold (5,000 tokens by default),
- it is text that is not a JSON object or array (plain text, a stack trace, a single number),
- its schema would not be small enough compared to the data (more than half its size by default),
- the tool failed,
- it is the output of `run_script` itself. That output is held to the same threshold: above it, the model gets the start of it and a note saying how large it was and to return less.

Files are always saved, whatever their size, unless they are images and you set `storeImages` to `false`.

If anything goes wrong inside shapemode, the model also gets the original result. A tool call that succeeded never fails because of it.

## Usage with LangChain

```bash
pnpm add shapemode langchain @langchain/core
```

```ts
import { createAgent } from "langchain"
import { shapeModeMiddleware } from "shapemode/langchain"

const agent = createAgent({
  model,
  tools: [searchInvoices, listCustomers],
  middleware: [shapeModeMiddleware()],
})
```

Your tools stay as they are. The middleware looks at what they return and adds the `run_script` tool to the agent.

Each thread (`configurable.thread_id`) gets its own files: a script only sees the results of its own conversation. Calls made without a thread id share one set of files, apart from the threads. This also holds for a `fileSystem` you pass: each thread's files are kept in a directory of their own inside `tool-results` and `scratch` (`tool-results/thread-<id>/…`, or `tool-results/no-thread/…`), and the model never sees that name.

A tool answers with text, or with a list of pieces (text, images, files), which is what MCP tools do. The middleware handles:

- **Text**, and a list holding a single piece of text: replaced by a schema when it is large JSON. It is saved under the id of the tool call, `tool-results/<tool call id>`.
- **Files in a list**: every piece that holds its content is saved and replaced, where it was, by its description. One file is saved as `tool-results/<tool call id>`, several as `tool-results/<tool call id>/1`, `/2`, and so on. The other pieces stay as they are.

A file is recognised in LangChain's standard formats (base64 text or bytes) and in the formats of Anthropic (`image` and `document` with a `source`) and OpenAI (`image_url`, `file`, and their Responses API forms, holding a `data:` URL), since a tool written for one provider answers in that provider's format.

A piece that only points to a file (a URL, the id of a file kept by a provider) is left alone: there is no content to save.

## Usage with the Vercel AI SDK

> Alpha: tested with fakes only, not yet against the real API. See the [roadmap](#roadmap).

```bash
pnpm add shapemode ai
```

```ts
import { generateText, isStepCount } from "ai"
import { shapeModeTools } from "shapemode/ai-sdk"

const result = await generateText({
  model,
  tools: shapeModeTools({ searchInvoices, listCustomers }),
  stopWhen: isStepCount(10),
  prompt: "How many invoices are open?",
})
```

`shapeModeTools` gives back your tools, plus the `run_script` tool. It works through `toModelOutput`, which decides what the model receives for a tool result. So the model gets the schema, and your code still gets what the tool returned, whole: in `toolResults`, in the stream and in the UI. A tool that has its own `toModelOutput` keeps it: shapemode looks at what it gives, text, JSON or a list of parts with files.

The AI SDK calls `toModelOutput` each time it builds messages for the model, with `convertToModelMessages` as well: pass it the same tools, and use a [file system](#file-system) that lasts as long as the conversation.

It takes the same [options](#options), or a `ShapeMode`. To keep conversations apart in one store, give each its scope: `shapeModeTools(tools, shapeMode.scope(chatId))`.

## Usage with the OpenAI SDK

> Alpha: tested with fakes only, not yet against the real API. See the [roadmap](#roadmap).

```bash
pnpm add shapemode openai
```

The OpenAI SDK has no agent: you write the loop that calls the model and runs the tools. `OpenAIShapeMode` gives you the `run_script` tool to pass in `tools`, and builds the message that answers each tool call.

Here is a whole loop with Chat Completions. `runMyTool` is your code: it runs one of your tools and returns its result as text.

```ts
import OpenAI from "openai"
import { OpenAIShapeMode } from "shapemode/openai"

const client = new OpenAI()
const shapeMode = new OpenAIShapeMode()

const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
  { role: "user", content: "How many invoices are open?" },
]

while (true) {
  const completion = await client.chat.completions.create({
    model,
    messages,
    tools: [...tools, shapeMode.chatTool],
  })

  const message = completion.choices[0].message
  messages.push(message)

  // No tool call: the model has answered.
  if (!message.tool_calls?.length) {
    console.log(message.content)
    break
  }

  for (const toolCall of message.tool_calls) {
    // A call to one of your tools is given to your function, and its result goes through shapemode.
    // A call to run_script is answered for you: your function is not called.
    messages.push(await shapeMode.handleToolCall(toolCall, (call) => runMyTool(call)))
  }
}
```

The same loop with the Responses API:

```ts
const input: OpenAI.Responses.ResponseInput = [{ role: "user", content: "How many invoices are open?" }]

while (true) {
  const response = await client.responses.create({
    model,
    input,
    tools: [...tools, shapeMode.responsesTool],
  })
  input.push(...response.output)

  const calls = response.output.filter((item) => item.type === "function_call")
  if (calls.length === 0) {
    console.log(response.output_text)
    break
  }

  for (const call of calls) {
    input.push(await shapeMode.handleFunctionCall(call, (functionCall) => runMyTool(functionCall)))
  }
}
```

There, a tool can also answer with files (`input_image`, `input_file`, holding a `data:` URL): they are saved and replaced by their description.

If you build the messages yourself, pass them through `handleToolMessage` or `handleFunctionCallOutput`.

## Usage with the OpenAI Agents SDK

> Alpha: tested with fakes only, not yet against the real API. See the [roadmap](#roadmap).

```bash
pnpm add shapemode @openai/agents
```

```ts
import { Agent, run } from "@openai/agents"
import { shapeModeTools } from "shapemode/openai-agents"

const agent = new Agent({
  name: "Billing",
  instructions: "You answer questions about invoices.",
  tools: shapeModeTools([searchInvoices, listCustomers]),
})

const result = await run(agent, "How many invoices are open?")
```

`shapeModeTools` gives back your tools, plus the `run_script` tool. The SDK runs the loop: a function tool that returns a large result gives its schema instead. A tool returns text, any value (the SDK sends it as JSON), or blocks (`text`, `image`, `file`): an image or a file that holds its content is saved and replaced by its description.

Some tools are left as they are:

- Hosted tools (web search, file search...): they run at OpenAI, and their results never come back to your code.
- A tool with an `outputSchema`: a schema in place of its result would not match it.
- The tools of `mcpServers`: the agent loads them itself. To shape them, load them and pass them to `shapeModeTools`.

It takes the same [options](#options), or a `ShapeMode`. To keep conversations apart in one store, give each its scope: `shapeModeTools(tools, shapeMode.scope(conversationId))`.

## Usage with the Anthropic SDK

> Alpha: tested with fakes only, not yet against the real API. See the [roadmap](#roadmap).

```bash
pnpm add shapemode @anthropic-ai/sdk
```

```ts
import { AnthropicShapeMode } from "shapemode/anthropic"

const shapeMode = new AnthropicShapeMode()

const response = await client.messages.create({
  model,
  max_tokens: 4096,
  messages,
  tools: [...tools, shapeMode.tool],
})

const results = []
for (const block of response.content) {
  if (block.type === "tool_use") {
    // Your function runs your tool and returns its result. A call to run_script is answered for you.
    results.push(await shapeMode.handleToolUse(block, (toolUse) => runMyTool(toolUse.name, toolUse.input)))
  }
}
messages.push({ role: "assistant", content: response.content }, { role: "user", content: results })
```

A tool returns text, or a list of blocks: an `image` or a `document` that holds its content is saved and replaced by its description.

If you build the `tool_result` blocks yourself, pass them through `handleToolResult`. One with `is_error` is left alone.

## Usage with the Claude Agent SDK

> Alpha: tested with fakes only, not yet against the real API. See the [roadmap](#roadmap).

```bash
pnpm add shapemode @anthropic-ai/claude-agent-sdk
```

```ts
import { query } from "@anthropic-ai/claude-agent-sdk"
import { ClaudeAgentShapeMode } from "shapemode/claude-agent-sdk"

const shapeMode = new ClaudeAgentShapeMode()

for await (const message of query({
  prompt: "How many invoices are open?",
  options: shapeMode.options({ mcpServers: { billing } }),
})) {
  if (message.type === "result") {
    console.log(message.result)
  }
}
```

`shapeMode.options` gives back your options with three things added, which you can also pass yourself:

- `shapeMode.mcpServer`, in `mcpServers` under the name `shapemode`: an MCP server that holds the script tool. The agent knows it as `mcp__shapemode__run_script`.
- `shapeMode.hook`, in `hooks.PostToolUse`: it looks at what every MCP tool returns, and gives the model the schema of a large result, or the description of a file (an `image`, an `audio`, a `resource` that holds its content).
- `shapeMode.toolName`, in `allowedTools`: the agent runs scripts without asking.

The tools you define with `tool()` and `createSdkMcpServer()` are MCP tools, like the ones of any MCP server you connect: they are all covered. The built-in tools (Read, Bash, Grep...) are left alone.

Use one instance per conversation, or `shapeMode.scope(conversationId)` to keep conversations apart in one store.

## Usage with AWS Bedrock

> Alpha: tested with fakes only, not yet against the real API. See the [roadmap](#roadmap).

```bash
pnpm add shapemode @aws-sdk/client-bedrock-runtime
```

This is for the Converse API.

```ts
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime"
import { BedrockShapeMode } from "shapemode/bedrock"

const shapeMode = new BedrockShapeMode()

const response = await client.send(
  new ConverseCommand({ modelId, messages, toolConfig: { tools: [...tools, shapeMode.tool] } }),
)

const results = []
for (const block of response.output?.message?.content ?? []) {
  if (block.toolUse) {
    // Your function runs your tool and returns its result. A call to run_script is answered for you.
    results.push(await shapeMode.handleToolUse(block.toolUse, (toolUse) => runMyTool(toolUse)))
  }
}
messages.push(response.output.message, { role: "user", content: results })
```

A tool returns a list of blocks. A large `text` or `json` block is replaced by a `text` block that holds its schema. An `image`, a `video` or a `document` that holds its bytes is saved and replaced by its description.

If you build the `toolResult` blocks yourself, pass them through `handleToolResult`. One with the `error` status is left alone.

## Usage with Bedrock Agents

> Alpha: tested with fakes only, not yet against the real API. See the [roadmap](#roadmap).

```bash
pnpm add shapemode @aws-sdk/client-bedrock-agent-runtime
```

A Bedrock agent runs its own loop, at AWS. shapemode can only see the tool calls the agent hands back to your code, which is called return of control. What a Lambda function returns goes straight to the agent.

`BedrockAgentsShapeMode` gives you an action group that holds the `run_script` function, set to return control, and answers what the agent hands back. Here is a whole loop with an inline agent. `runMyTool` is your code: it runs one of your tools and returns its result as text.

```ts
import { BedrockAgentRuntimeClient, InvokeInlineAgentCommand } from "@aws-sdk/client-bedrock-agent-runtime"
import { BedrockAgentsShapeMode } from "shapemode/bedrock-agents"

const client = new BedrockAgentRuntimeClient()
// One scope per session: each conversation has its own files.
const shapeMode = new BedrockAgentsShapeMode().scope(sessionId)

let inputText: string | undefined = "How many invoices are open?"
let sessionState = undefined

while (true) {
  const response = await client.send(
    new InvokeInlineAgentCommand({
      sessionId,
      foundationModel,
      instruction: `${instruction}\n\n${shapeMode.instructions}`,
      actionGroups: [...actionGroups, shapeMode.actionGroup],
      inputText,
      inlineSessionState: sessionState,
    }),
  )

  let returnControl
  for await (const event of response.completion ?? []) {
    if (event.chunk?.bytes) {
      process.stdout.write(new TextDecoder().decode(event.chunk.bytes))
    }
    returnControl ??= event.returnControl
  }

  // The agent handed nothing back: it has answered.
  if (!returnControl) {
    break
  }

  // A call to one of your tools is given to your function, and its result goes through shapemode.
  // A call to run_script is answered for you: your function is not called.
  sessionState = await shapeMode.handleReturnControl(returnControl, (input) => runMyTool(input))
  inputText = undefined
}
```

With an agent you created (`InvokeAgentCommand`), add an action group with the fields of `shapeMode.actionGroup` to it, and send the results back in `sessionState`.

Things to know:

- Bedrock limits the description of a function, so the `run_script` function only holds the start of how to write a script. The whole of it is in `shapeMode.instructions`: add it to the instruction of your agent.
- A call has no id of its own. A result is saved under the id of the invocation, `tool-results/<invocation id>`, followed by its position when the agent hands back several calls: `tool-results/<invocation id>-2`.
- Your function returns a text, or the whole result as Bedrock takes it (`{ functionResult }` or `{ apiResult }`) when you need to set more than its text. A result with a `responseState` reports a failure: it is left alone.
- Only text bodies are looked at. Images in a result stay as they are.

### What the loop adapters share

This is for the OpenAI SDK, the Anthropic SDK, Bedrock and Bedrock Agents, where the loop is yours.

- They take the same [options](#options), or a `ShapeMode`.
- Results are saved under the id of the tool call, as with LangChain: `tool-results/<id>`, and `tool-results/<id>/1`, `/2`... for several files.
- When your function throws, the error is yours to handle: nothing is caught.
- One instance keeps all its files together. To serve several conversations from one store, use `shapeMode.scope(conversationId)`: it is the same adapter, working on the files of that conversation only.

## Options

Every option is optional.

| Option           | Default               | What it does                                                                                                        |
| ---------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `threshold`      | `5000`                | Text results at or below this many tokens are returned as they are. The output of a script is cut at the same size. |
| `maxRatio`       | `0.5`                 | The schema is used only if its size is at most this share of the data.                                              |
| `estimateTokens` | text length / 3       | Token counter. Pass your own for accurate counts.                                                                   |
| `toolName`       | `"run_script"`        | Name of the script tool, in case it clashes with one of yours.                                                      |
| `storeImages`    | `true`                | Set it to `false` to leave images in the result, for a model that looks at them.                                    |
| `fileSystem`     | in memory             | Where files are kept: tool results and what scripts write.                                                          |
| `sandbox`        | QuickJS (WebAssembly) | Runs the scripts, isolated from your process.                                                                       |
| `features`       | none                  | Your own functions for scripts to call, on top of `fs` and `jq`. See [Adding a feature](#adding-a-feature).         |

The limits of a script (`timeoutMs`, `memoryBytes`) are given to the sandbox when it is built: `new ShapeMode({ sandbox: new QuickJSSandbox({ timeoutMs: 5000, memoryBytes: 64 * 1024 * 1024 }) })`. A sandbox holds no files: `ShapeMode` hands it its file system with every script, so there is nothing to keep in step, and one sandbox can serve several instances.

`QuickJSSandbox`, `InMemoryFileSystem`, `ScopedFileSystem`, `FileSystemError`, `AccessGate`, `FeatureSet`, `JqRunner`, `jqFeature`, `resolveSandboxLimits` and `sandboxFailures` are exported from `shapemode`.

### Files

A script works on files. They are kept by the [file system](#file-system) you configured, memory by default: a script never touches your disk.

| Folder         | What it holds                                      | A script can        |
| -------------- | -------------------------------------------------- | ------------------- |
| `tool-results` | What tools returned: large JSON results and files. | read                |
| `scratch`      | Whatever scripts save for later scripts.           | read, write, delete |

```js
const invoices = JSON.parse(await fs.readFile("tool-results/call_1", "utf8"))
const open = invoices.filter((invoice) => invoice.status === "open")
await fs.writeFile("scratch/reports/open.json", JSON.stringify(open))
return open.length
```

A later script can read `scratch/reports/open.json` without going through the 500 invoices again.

`fs` works as Node's does, with the calls a script needs, all asynchronous:

| Call                                  | What it does                                                          |
| ------------------------------------- | --------------------------------------------------------------------- |
| `fs.readFile(path, encoding?)`        | The content of a file: a `Buffer`, or text when an encoding is given. |
| `fs.writeFile(path, data, encoding?)` | Creates a file in `scratch`, or replaces it. `data` is text or bytes. |
| `fs.createReadStream(path, options?)` | Reads a file in chunks. See [Large files](#large-files).              |
| `fs.readdir(path)`                    | The names in a folder. `/` lists the two top folders.                 |
| `fs.stat(path)`                       | `{ size }`, in bytes.                                                 |
| `fs.unlink(path)`                     | Deletes a file of `scratch`.                                          |

- **Encodings** are `"utf8"` (or `"utf-8"`) and `"base64"`, given as a string or as `{ encoding }`. As in Node, `readFile` without an encoding gives a `Buffer`, and a string is written as UTF-8.
- **`Buffer`** is a `Uint8Array` with `toString(encoding)`, plus `Buffer.from`, `Buffer.concat` and `Buffer.isBuffer`. That is why `JSON.parse(await fs.readFile(path))` works without an encoding. It is not all of Node's `Buffer`.
- **Node's habits** are met: `require("fs")`, `require("fs/promises")` and `fs.promises` all give this same `fs`. The synchronous calls can't exist: `fs.readFileSync` and the others fail with a message that names the call to use instead.
- **Paths** can be written with or without a leading slash, and subfolders are created as needed. A path that leaves the two folders is refused, `..` included, and so is one that holds a backslash or a control character.
- **`tool-results` is read-only**: a script can't change or delete what another script will read.
- **`scratch` has no limit** on the size of a file or on the number of files. Files stay until a script deletes them, and every script on the same file system sees them.
- **A mistake comes back as a script error** the model can fix: `No such file: tool-results/nope.`, `tool-results is read-only: use scratch instead.`, `tool-results/call_3 is not UTF-8 text: read it without an encoding, or with "base64".`

One difference with Node: reading a file that is not text with `"utf8"` is an error, where Node gives unreadable text.

A script has no libraries, so it can copy, cut or re-encode an image or a PDF, but it can't look inside one. Text files such as CSV are where files are the most useful today.

### Large files

A script can't hold a file bigger than its memory. `fs.createReadStream` reads it in chunks, with Node's options:

```js
let lines = 0
for await (const chunk of fs.createReadStream("tool-results/call_3", { encoding: "utf8" })) {
  lines += chunk.split("\n").length - 1
}
return lines
```

| Option          | Default    | What it does                                                              |
| --------------- | ---------- | ------------------------------------------------------------------------- |
| `encoding`      | none       | `"utf8"` or `"base64"` for text chunks. Without it, chunks are `Buffer`s. |
| `start`, `end`  | whole file | The bytes to read, counted from 0. `end` is included.                     |
| `highWaterMark` | `65536`    | The size of a chunk, in bytes.                                            |

- A text chunk never ends in the middle of a character.
- The stream also has `on("data" | "end" | "error" | "close")`, `setEncoding` and `destroy`. It has no `pipe`.
- Text is decoded inside the sandbox, at about 10 MB per second.
- There is no write stream: a file is written in one go.

### File system

The default file system keeps everything in memory for the life of the process and never frees it. For anything long-running, provide your own:

```ts
import type { FileSystem } from "shapemode"

const fileSystem: FileSystem = {
  resultsDir: "tool-results",
  writeDir: "scratch",

  async readFile(path) {
    // Resolves to a Uint8Array. Rejects when there is no such file.
  },
  createReadStream(path, { start, end } = {}) {
    // Returns an async iterable of Uint8Array: the bytes from start to end, end included.
  },
  async writeFile(path, content) {
    // content is a string (to store as UTF-8) or a Uint8Array.
  },
  async readdir(path) {
    // The names a directory holds directly, files and directories.
  },
  async stat(path) {
    // { size }, in bytes.
  },
  async unlink(path) {},
}
```

- **It only stores.** The rules a script lives by (read-only results, the two folders) are applied before it is called.
- **Paths are clean when they reach it**: no slash at either end, no `.`, no `..`, no backslash, no control character, and always under `resultsDir` or `writeDir`, as in `tool-results/call_1` or `scratch/reports/open.json`. A path is a literal name: never use it as a pattern (glob, SQL `LIKE`, Redis `KEYS`).
- **A file is bytes.** Text is given as a string for convenience and read back as its UTF-8 bytes.
- **Errors say what is wrong, not how to say it.** A missing file, or a call used on the wrong thing (a directory read as a file), must reject with a `FileSystemError`: `new FileSystemError("ENOENT", path)` for what is not there, `"EISDIR"` for a directory used as a file, `"ENOTDIR"` for a file used as a directory. The model is then told in the same words whatever the file system: `No such file: tool-results/call_1. It may have expired: call the original tool again.` Any other error (the store is down) reaches the model with its own message.
- **`writeDir` is optional.** Without it, scripts can only read.
- **`createReadStream` is called once per chunk** a script reads, with the range of that chunk. On S3, that is one ranged request per chunk.

To give each conversation its own files in a shared store, give each one a scope: `shapeMode.scope(conversationId)` is the same shape mode (settings, sandbox, features), working on the files of that scope only. They are kept in `tool-results/<scope>/…` and `scratch/<scope>/…`, and it sees no others. A scope is the name of a directory: no slash, no backslash, no control character. The LangChain middleware does this for each thread. Underneath, it wraps the file system in a `ScopedFileSystem`, which you can also use on its own: `new ScopedFileSystem(fileSystem, scope)`.

### Sandbox

Scripts are written by a model that has just read data you may not control, so a tool result can talk the model into writing a harmful one. That is why they never run in your process.

The default sandbox runs each script in [QuickJS](https://bellard.org/quickjs/), a small JavaScript engine compiled to WebAssembly:

- A script sees the JavaScript language, `console`, `fs`, `Buffer` and `jq`. There is no `process`, no network, no module other than `fs` and no timers: a script that calls `setTimeout` or `setInterval` fails with a `runtime` error, `'setTimeout' is not defined`, which the model sees and can correct.
- Every script gets a new VM, thrown away afterwards. Nothing is shared between two scripts, apart from the files.
- `timeoutMs` (30 seconds by default) stops a script wherever it is, a `while (true) {}` included. A `try/catch` in the script can't hold it back.
- `memoryBytes` caps the memory of the whole VM. Running out ends the script. The cap is rounded up to 16 MiB, the size of an empty VM, and it never exceeds 512 MiB, which is also what applies when you set no cap. Memory grows in steps, so a script can be stopped a little before the cap.
- A script that awaits something that can never happen is reported right away instead of waiting for the timeout.
- A recursion that never ends is a `stack overflow` error in the script, which it can catch.
- Four calls on files or to `jq` are answered at a time. A script can start more: they wait for their turn.

What a script returns decides what the model gets:

| The script returns                   | The model gets                                                      |
| ------------------------------------ | ------------------------------------------------------------------- |
| Text                                 | The text as it is, with no quotes added.                            |
| A number, a list, an object          | The value as JSON.                                                  |
| Nothing                              | What the script printed, or a sentence saying nothing was returned. |
| Bytes, a function, a circular object | A `not_serializable` error.                                         |

Whatever the script printed with `console` follows the output. When a script fails, the model gets the kind of failure, the line of the script and the message:

```
Script failed (runtime, line 3): cannot read property 'length' of null

Logs:
[log] rows [1,2]
```

A syntax error and an error thrown while the script runs have a line. A timeout, a memory failure and a thrown value that is not an error don't. A script can print 100,000 characters at most: what comes after is dropped, and the last log says so. The output and the logs together are then cut at `threshold`.

The script runs on the same thread as your agent: a script that computes for 10 seconds keeps the event loop busy for 10 seconds. Lower `timeoutMs` if that matters to you.

To run scripts somewhere else (`isolated-vm`, a separate process, a remote service), implement `Sandbox`. It has one method:

```ts
import {
  resolveSandboxLimits,
  sandboxFailures,
  type Sandbox,
  type SandboxInput,
  type SandboxLimits,
  type SandboxResult,
  type FeatureSet,
} from "shapemode"

class MySandbox implements Sandbox {
  private readonly limits: Required<SandboxLimits>

  constructor(limits?: SandboxLimits) {
    // 30 seconds and no memory cap, unless you say otherwise.
    this.limits = resolveSandboxLimits(limits)
  }

  async run({ code }: SandboxInput, features: FeatureSet): Promise<SandboxResult> {
    // `code` is the body of an async function.
    // Give it one function per entry of `features.list`, and answer every call with:
    //   await features.call(feature.name, args)
    // Respect this.limits.timeoutMs and this.limits.memoryBytes.
    return { ok: true, result: "42", logs: [] }
  }
}

const shapeMode = new ShapeMode({ sandbox: new MySandbox({ timeoutMs: 5000 }) })
```

- **`features.call` is where the rules are**: the feature set comes with every script, built on the file system `ShapeMode` saves results in. It checks the arguments, keeps paths inside the two folders, keeps `tool-results` read-only and handles encodings. Never give a script the file system itself.
- **Its calls** are listed in `features.list`: `readFile`, `writeFile`, `read` (a range of bytes, behind `createReadStream`), `readdir`, `stat`, `unlink`, `jq`, and the ones you added. A feature marked `global` is a function the script calls by its name; `fs` is yours to build from the others. A call answers with text, with bytes for a file read without an encoding, or with nothing. When the feature says `answersJson`, the text is JSON to parse for the script.
- **A failing script is reported, not thrown**: return `{ ok: false, error: { kind, message, line }, logs }`. The message goes to the model so it can fix its code, with the line when you know it (the first line of the script is 1). `sandboxFailures(timeoutMs)` gives the errors every sandbox words the same way: timeout, out of memory, a value that can't be returned.
- **`result`** is what the script returned: a string as it is, anything else as JSON text, `undefined` for nothing.

### Adding a feature

A feature is a function a script can call, answered outside the sandbox: it can do what a script can't, like calling one of your services. `fs` and `jq` are features themselves.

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

- **`doc` is all the model knows about it**: the line is added to the description of the script tool.
- **`run` gets the arguments as the script wrote them**: a string, a number, bytes as a `Uint8Array`, `undefined` for anything else. A parameter with `type: "string"` is checked before it is called, unless it is `optional` and left out; the others are for `run` to check. What a script gives after the last parameter is ignored. It answers with text, bytes or nothing, and with `answersJson` the text is parsed for the script.
- **An error it throws is the script's to catch**, and its message is shown to the model.
- **Files go through `context.files`**, the second argument of `run`: `await files.readText(path)`. It is an `AccessGate`, the checkpoint every path written by the model goes through: it applies the rules a script lives by, so a feature can't read outside the two folders or write in `tool-results`. `context.signal` aborts when the script is over.
- **A feature named like a built-in one takes its place**: `jqFeature(new JqRunner(8))` is `jq` with eight filters running at a time instead of four.
- Only four calls are answered at a time, yours included, and a script waits for the answer: a slow feature counts against `timeoutMs`.

### Filtering with jq

A script can run a [jq](https://jqlang.org) filter over a JSON file, in either folder. Only what the filter keeps enters the sandbox:

```js
const open = await jq(path, '[.[] | select(.status == "open") | {id, total}]')
```

The filter must produce exactly one value, so a stream has to be wrapped in `[ ]`. A filter that fails is reported to the model like any script error.

A filter is contained like a script is:

- Every filter runs in its own worker thread, which is terminated when the filter is done, when its script is over, or after the script's `timeoutMs`. A filter that loops forever is stopped there, and it doesn't block the event loop meanwhile.
- jq is compiled to WebAssembly: a filter can't read your files, your environment variables or the network.
- jq's memory stops at 256 MiB, where the filter fails with an error. jq needs about ten times the size of a file, so a file above roughly 25 MB can't be filtered. Use `fs.createReadStream` for those.
- Four filters run at once at most, all scripts included. The others wait for their turn.

## Use it with another framework

The core has no framework dependency.

```ts
import { ShapeMode } from "shapemode"

const shapeMode = new ShapeMode()

// After each tool call that returns text. The id names the file: a tool call id does well.
const outcome = await shapeMode.handleToolResult(id, toolResultText)
// When outcome.stored is true, outcome.content is what the model should receive in place of the result:
// its schema and where it was saved. Otherwise, give the model the result as it is:
// outcome.reason says why it was left alone.

// After each tool call that returns a file, it works the same way:
const fileOutcome = await shapeMode.handleToolFile(id, { data: bytes, mimeType: "application/pdf" })
// When fileOutcome.stored is true, fileOutcome.content goes to the model in place of the file.
// Otherwise, give the model the file as the tool returned it.

// Create a tool in your framework from shapeMode.runScriptToolDefinition
// (name, description, zod schema), and use this as its handler:
const output = await shapeMode.runScript({ code })
```

The three methods must share a file system: use one `ShapeMode` instance per conversation, or one per agent when conversations can share their files. See [Files](#files) to keep conversations apart in one store.

## Why not code mode?

Code mode and programmatic tool calling have the model write code against typed tool signatures. That works well when the API declares what it returns.

Most tools don't. MCP servers and internal APIs often return undocumented JSON. shapemode reads the schema from the result that came back, so it works on tools you don't control.

It also leaves your agent as it is: normal tool calling, plus one tool.

## Limitations

- A running script blocks the event loop until it finishes or hits its timeout. See [Sandbox](#sandbox).
- A large result costs one more model call, since the model has to write a script before it can answer.
- A long string inside JSON (`{ "biography": "…" }`) is described as `"type": "string"`. The model has to fetch it with a script to read it.
- The schema says nothing about values: no counts, no enums, no samples.
- The in-memory file system grows until the process stops.
- A script has no libraries: it can't parse a PDF or decode an image.
- A stored image is no longer seen by a model that looks at images, unless `storeImages` is `false`.
- Files are written in one go: there is no write stream.

## Roadmap

- [x] QuickJS sandbox as the default, with a memory cap and a timeout that really stops the script, in place of the in-process one
- [ ] Preview of long strings next to the schema
- [ ] Counts, enums and samples in the schema
- [x] A file system for scripts: results in `tool-results`, their own files in `scratch`
- [x] Files returned by tools (images, PDF, CSV) saved as bytes, with their path, type and size given to the model
- [x] Node-like `fs`: encodings, `Buffer`, `createReadStream` for files too large to load
- [x] Export `InMemoryFileSystem` and `QuickJSSandbox`, so limits can be set without writing a sandbox
- [x] Files in the formats of Anthropic and OpenAI, read by code shared between adapters
- [x] Adapters for the Vercel AI SDK, the OpenAI SDK and Agents SDK, the Anthropic SDK and Claude Agent SDK, AWS Bedrock and Bedrock Agents, in alpha
- [ ] Take these adapters out of alpha: an integration test against the real API for each, the README examples run, the peer dependency ranges checked. For the Claude Agent SDK, that the agent takes the output the hook replaces. For Bedrock Agents, the limit on a function description and the return of control loop
- [ ] File lifetime: expiry, size bound, one scope per conversation. Later, the agent may decide what to keep
- [ ] Options validation
- [x] Script logs and error line returned to the model
- [ ] `onError` hook: today the LangChain middleware falls back to the original result without telling anyone, even when the file system is down
- [ ] File references in tool arguments: the model passes the path of a stored file to another tool (`shapemode://tool-results/call_1`), and the content is put in its place before the tool runs, so it never goes through the context. Opt-in, with the tools allowed to receive one
- [ ] Never return a schema that is larger than the original result (possible today with a very low `threshold`, since the hint and id are not counted)
- [ ] Schema built from a sample of very large arrays
- [ ] Reuse of scripts on results with the same shape
- [ ] Script output sent straight to the user, without another model call
- [ ] Benchmark: tokens and round trips, with and without shapemode

## Development

```bash
pnpm install
```

```bash
pnpm lint
```

```bash
pnpm typecheck
```

Unit tests, with coverage, which must stay at 100%. The commit hook runs this:

```bash
pnpm test:coverage
```

Unit tests alone:

```bash
pnpm test:unit
```

Integration tests. They run a real agent with and without shapemode, check its answers, and print the time, the tokens and the cost of both:

```bash
pnpm test:integration
```

They need `ANTHROPIC_API_KEY`, in the environment or in a `.env` file, and are skipped without it. One run costs about $0.60 on the default model, `claude-opus-5-5`. Set `SHAPEMODE_TEST_MODEL` to use another one.

Both:

```bash
pnpm test
```

The benchmark behind [Measured with a real agent](#measured-with-a-real-agent). It runs eleven cases with and without shapemode on Opus and Sonnet, and prints the tables. It needs the same key and costs about $3.50. `SHAPEMODE_BENCHMARK_MODELS` picks the models:

```bash
pnpm benchmark
```

## License

MIT
