import type {
  AgentActionGroup,
  ContentBody,
  FunctionInvocationInput,
  InvocationInputMember,
  InvocationResultMember,
  ReturnControlPayload,
} from "@aws-sdk/client-bedrock-agent-runtime"
import type { ShapeMode } from "../core/ShapeMode.js"
import type { ShapeModeOptions } from "../core/types.js"
import { runScriptFromInput, toShapeMode } from "../providers/runScript.js"
import { shapeText } from "../providers/shapeBlocks.js"

/**
 * Bedrock takes at most this many characters for the description of a function.
 */
const MAX_DESCRIPTION_LENGTH = 1200

/**
 * The name of the action group the script tool is in.
 */
const ACTION_GROUP_NAME = "shapemode"

/**
 * The content type an API result is sent under when your function returns a plain text.
 */
const JSON_CONTENT_TYPE = "application/json"

/**
 * A description that fits Bedrock's limit: as many of its lines as the limit takes, all of them when it's short.
 */
function fitDescription(description: string): string {
  const lines: string[] = []
  let length = 0
  for (const line of description.split("\n")) {
    length += line.length + 1
    if (length > MAX_DESCRIPTION_LENGTH) {
      break
    }
    lines.push(line)
  }
  return lines.join("\n")
}

/**
 * What the session state takes to give the results of the tools back to the agent.
 */
type ReturnControlResults = {
  invocationId: string | undefined
  returnControlInvocationResults: InvocationResultMember[]
}

/**
 * Plugs shape mode into a Bedrock agent that hands its tool calls back to your code (return of control).
 * It does three things:
 * - it gives you the action group that holds the script tool, to add to your agent,
 * - it turns the results of your tools into what to send back, where a large result is swapped for its schema,
 * - it answers the calls to the script tool itself.
 *
 * ```
 * const shapeMode = new BedrockAgentsShapeMode().scope(sessionId)
 *
 * // In the response stream of InvokeAgent or InvokeInlineAgent:
 * if (event.returnControl) {
 *   const results = await shapeMode.handleReturnControl(event.returnControl, (input) => runMyTool(input))
 *   // Send them back in the next call: sessionState: { ...results }
 * }
 * ```
 *
 * Only tools whose calls come back to your code can be shaped: what a Lambda function returns
 * goes straight to the agent.
 */
export class BedrockAgentsShapeMode {
  /**
   * The action group that holds the script tool. Its calls are handed back to your code.
   * Pass it in `actionGroups` to `InvokeInlineAgent`, or create it on your agent with the same fields.
   */
  public readonly actionGroup: AgentActionGroup

  /**
   * How to write a script, in full. Bedrock limits the description of a function, so the one
   * in `actionGroup` may hold only the start of it: add this to the instruction of your agent.
   */
  public readonly instructions: string

  private readonly shapeMode: ShapeMode
  private readonly toolName: string

  public constructor(options?: ShapeModeOptions | ShapeMode) {
    this.shapeMode = toShapeMode(options)
    const { name, description } = this.shapeMode.runScriptToolDefinition
    this.toolName = name
    this.instructions = `How to use the ${name} function:\n${description}`
    this.actionGroup = {
      actionGroupName: ACTION_GROUP_NAME,
      description: "Runs scripts against stored tool results.",
      actionGroupExecutor: { customControl: "RETURN_CONTROL" },
      functionSchema: {
        functions: [
          {
            name,
            description: fitDescription(description),
            parameters: {
              code: { type: "string", required: true, description: "Body of an async JavaScript function." },
            },
          },
        ],
      },
    }
  }

  /**
   * The same adapter for one scope: same settings, and only the files of that scope. The id of the session
   * does well: each conversation then has its own files. See `ShapeMode.scope`.
   */
  public scope(scope: string): BedrockAgentsShapeMode {
    return new BedrockAgentsShapeMode(this.shapeMode.scope(scope))
  }

  /**
   * Answers the tool calls an agent handed back. A call to the script tool is run here. Any other is given
   * to `run`, which runs your tool and returns its result: a text, or the whole result as Bedrock takes it,
   * when you need to set more than its text.
   *
   * Resolves to what the session state of the next call takes: `sessionState: { ...results }`.
   * The results are in the order of the calls. A result is saved under the id of the invocation,
   * followed by its position when there are several calls: `<invocation id>-2`.
   *
   * When `run` throws, the error is yours to handle: nothing is caught here.
   */
  public async handleReturnControl(
    returnControl: ReturnControlPayload,
    run: (input: InvocationInputMember) => string | InvocationResultMember | Promise<string | InvocationResultMember>,
  ): Promise<ReturnControlResults> {
    const { invocationId, invocationInputs = [] } = returnControl
    const results: InvocationResultMember[] = []

    for (const [index, input] of invocationInputs.entries()) {
      const call = input.functionInvocationInput
      if (call?.function === this.toolName) {
        // The output of a script is what the model asked for: it goes back as it is.
        results.push(await this.runScript(call))
        continue
      }
      const returned = await run(input)
      const result = typeof returned === "string" ? toResult(input, returned) : returned
      const id = invocationInputs.length === 1 ? invocationId : `${invocationId}-${index + 1}`
      results.push(invocationId === undefined ? result : await this.handleInvocationResult(`${id}`, result))
    }

    return { invocationId, returnControlInvocationResults: results }
  }

  /**
   * Passes a result you built yourself through shape mode, saved under `id`. It comes back as it is when
   * there's nothing to swap, when it reports a failure and when it holds several bodies.
   * The result of the script tool must not go through this.
   */
  public async handleInvocationResult(id: string, result: InvocationResultMember): Promise<InvocationResultMember> {
    const inner = result.functionResult ?? result.apiResult
    const [entry, ...others] = Object.entries(inner?.responseBody ?? {})
    if (inner === undefined || inner.responseState !== undefined || entry === undefined || others.length > 0) {
      return result
    }

    const [contentType, content] = entry
    const shaped = typeof content.body === "string" ? await shapeText(this.shapeMode, id, content.body) : undefined
    if (shaped === undefined) {
      return result
    }
    const responseBody: Record<string, ContentBody> = { [contentType]: { ...content, body: shaped } }
    return result.functionResult
      ? { functionResult: { ...result.functionResult, responseBody } }
      : { apiResult: { ...result.apiResult, responseBody } as NonNullable<InvocationResultMember["apiResult"]> }
  }

  /**
   * Runs the script tool on the parameters the model wrote. When they're wrong, the agent is asked
   * to prompt the model again with what we answered.
   */
  private async runScript(call: FunctionInvocationInput): Promise<InvocationResultMember> {
    const input = Object.fromEntries((call.parameters ?? []).map(({ name, value }) => [name, value]))
    const { text, isError } = await runScriptFromInput(this.shapeMode, input)
    return {
      functionResult: {
        actionGroup: call.actionGroup,
        function: call.function,
        agentId: call.agentId,
        responseBody: { TEXT: { body: text } },
        ...(isError && { responseState: "REPROMPT" as const }),
      },
    }
  }
}

/**
 * The result Bedrock takes for a tool that returned a text: it names the call it answers.
 * An API call is answered as a success, with the text as its JSON body.
 */
function toResult(input: InvocationInputMember, body: string): InvocationResultMember {
  const { functionInvocationInput: call, apiInvocationInput: api } = input
  if (api !== undefined) {
    return {
      apiResult: {
        actionGroup: api.actionGroup,
        apiPath: api.apiPath,
        httpMethod: api.httpMethod,
        agentId: api.agentId,
        httpStatusCode: 200,
        responseBody: { [JSON_CONTENT_TYPE]: { body } },
      },
    }
  }
  return {
    functionResult: {
      actionGroup: call?.actionGroup,
      function: call?.function,
      agentId: call?.agentId,
      responseBody: { TEXT: { body } },
    },
  }
}
