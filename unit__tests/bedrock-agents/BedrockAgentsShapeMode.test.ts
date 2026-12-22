import type {
  InvocationInputMember,
  InvocationResultMember,
  ReturnControlPayload,
} from "@aws-sdk/client-bedrock-agent-runtime"
import { describe, expect, it } from "vitest"
import { BedrockAgentsShapeMode } from "../../src/bedrock-agents/BedrockAgentsShapeMode.js"
import * as entry from "../../src/bedrock-agents/index.js"
import { FakeSandbox, largeRows, largeText, RecordingFileSystem } from "../fixtures.js"

function functionInput(
  name: string = "search",
  parameters: { name: string; value: string }[] = [],
): InvocationInputMember {
  return { functionInvocationInput: { actionGroup: "billing", function: name, agentId: "agent_1", parameters } }
}

const apiInput: InvocationInputMember = {
  apiInvocationInput: { actionGroup: "billing", apiPath: "/invoices", httpMethod: "GET", agentId: "agent_1" },
}

function returnControl(...invocationInputs: InvocationInputMember[]): ReturnControlPayload {
  return { invocationId: "inv_1", invocationInputs }
}

/** The single result of a call to `search` whose tool returns `returned`. */
async function handle(
  shapeMode: BedrockAgentsShapeMode,
  returned: string | InvocationResultMember,
  input: InvocationInputMember = functionInput(),
): Promise<InvocationResultMember> {
  const { returnControlInvocationResults } = await shapeMode.handleReturnControl(returnControl(input), () => returned)
  return returnControlInvocationResults[0] as InvocationResultMember
}

function textOf(result: InvocationResultMember | undefined): string {
  return result?.functionResult?.responseBody?.TEXT?.body ?? ""
}

const lengthOf =
  (id: string) =>
  async (getData: (id: string) => Promise<unknown>): Promise<unknown> =>
    ((await getData(id)) as unknown[]).length

describe("BedrockAgentsShapeMode", () => {
  it("is exported from the bedrock-agents entry point, and nothing else is", () => {
    expect(Object.keys(entry)).toEqual(["BedrockAgentsShapeMode"])
    expect(entry.BedrockAgentsShapeMode).toBe(BedrockAgentsShapeMode)
  })

  it("gives an action group that hands the script tool back to your code", () => {
    const { actionGroup, instructions } = new BedrockAgentsShapeMode()
    expect(actionGroup.actionGroupName).toBe("shapemode")
    expect(actionGroup.actionGroupExecutor).toEqual({ customControl: "RETURN_CONTROL" })

    const [definition, ...others] = actionGroup.functionSchema?.functions ?? []
    expect(others).toEqual([])
    expect(definition?.name).toBe("run_script")
    expect(definition?.parameters?.code).toMatchObject({ type: "string", required: true })

    // The description is cut at Bedrock's limit, on a line: the whole of it is in the instructions.
    expect(definition?.description?.length).toBeLessThanOrEqual(1200)
    expect(definition?.description).toContain("Run JavaScript")
    expect(instructions.startsWith("How to use the run_script function:\nRun JavaScript")).toBe(true)
    expect(instructions).toContain(definition?.description)
    expect(instructions).toContain("console.log")
  })

  it("gives the tool under a custom name", () => {
    const { actionGroup, instructions } = new BedrockAgentsShapeMode({ toolName: "query_results" })
    expect(actionGroup.functionSchema?.functions?.[0]?.name).toBe("query_results")
    expect(instructions).toContain("How to use the query_results function:")
  })

  describe("handleReturnControl", () => {
    it("runs your tool with each call, and gives the results in the shape the session state takes", async () => {
      const seen: unknown[] = []
      const inputs = [functionInput(), apiInput]
      const results = await new BedrockAgentsShapeMode().handleReturnControl(
        returnControl(...inputs),
        async (input) => {
          seen.push(input)
          return "small"
        },
      )

      expect(seen).toEqual(inputs)
      expect(results).toEqual({
        invocationId: "inv_1",
        returnControlInvocationResults: [
          {
            functionResult: {
              actionGroup: "billing",
              function: "search",
              agentId: "agent_1",
              responseBody: { TEXT: { body: "small" } },
            },
          },
          {
            apiResult: {
              actionGroup: "billing",
              apiPath: "/invoices",
              httpMethod: "GET",
              agentId: "agent_1",
              httpStatusCode: 200,
              responseBody: { "application/json": { body: "small" } },
            },
          },
        ],
      })
    })

    it("answers nothing when there's no call", async () => {
      const results = await new BedrockAgentsShapeMode().handleReturnControl({ invocationId: "inv_1" }, () => "")
      expect(results).toEqual({ invocationId: "inv_1", returnControlInvocationResults: [] })
    })

    it("replaces a large result with its schema, saved under the id of the invocation", async () => {
      const fileSystem = new RecordingFileSystem()
      const result = await handle(new BedrockAgentsShapeMode({ fileSystem }), largeRows)

      const shaped = JSON.parse(textOf(result))
      expect(shaped.schema.type).toBe("array")
      expect(shaped.path).toBe("tool-results/inv_1")
      expect(fileSystem.data.get("tool-results/inv_1")).toBe(largeRows)
      expect(result.functionResult).toMatchObject({ actionGroup: "billing", function: "search" })
    })

    it("saves the results of several calls under the id and their position", async () => {
      const fileSystem = new RecordingFileSystem()
      const shapeMode = new BedrockAgentsShapeMode({ fileSystem })
      const { returnControlInvocationResults: results } = await shapeMode.handleReturnControl(
        returnControl(functionInput(), apiInput),
        () => largeRows,
      )

      expect(JSON.parse(textOf(results[0])).path).toBe("tool-results/inv_1-1")
      const api = results[1]?.apiResult
      expect(JSON.parse(api?.responseBody?.["application/json"]?.body ?? "").path).toBe("tool-results/inv_1-2")
      expect(api).toMatchObject({ apiPath: "/invoices", httpStatusCode: 200 })
      expect([...fileSystem.data.keys()]).toEqual(["tool-results/inv_1-1", "tool-results/inv_1-2"])
    })

    it("takes a whole result from your tool, and leaves alone what a schema wouldn't help with", async () => {
      const shapeMode = new BedrockAgentsShapeMode()
      const results: InvocationResultMember[] = [
        { functionResult: { actionGroup: "billing", responseBody: { TEXT: { body: largeText } } } },
        {
          functionResult: {
            actionGroup: "billing",
            responseBody: { TEXT: { body: largeRows } },
            responseState: "FAILURE",
          },
        },
        {
          functionResult: { actionGroup: "billing", responseBody: { TEXT: { body: largeRows }, OTHER: { body: "x" } } },
        },
        { functionResult: { actionGroup: "billing", responseBody: { TEXT: { images: [] } } } },
        { functionResult: { actionGroup: "billing" } },
        { apiResult: { actionGroup: "billing", responseBody: {} } },
        { $unknown: ["other", {}] },
      ]
      for (const result of results) {
        expect(await handle(shapeMode, result)).toBe(result)
      }
    })

    it("leaves the results alone when the invocation has no id", async () => {
      const shapeMode = new BedrockAgentsShapeMode()
      const results = await shapeMode.handleReturnControl({ invocationInputs: [functionInput()] }, () => largeRows)
      expect(textOf(results.returnControlInvocationResults[0])).toBe(largeRows)
    })

    it("runs a call to the script tool itself, on the stored results", async () => {
      const sandbox = new FakeSandbox(lengthOf("inv_1"))
      const shapeMode = new BedrockAgentsShapeMode({ sandbox })
      await handle(shapeMode, largeRows)

      const script = functionInput("run_script", [{ name: "code", value: "return 1" }])
      const result = await shapeMode.handleReturnControl(returnControl(script), () => {
        throw new Error("The script tool is not yours to run")
      })
      expect(result.returnControlInvocationResults).toEqual([
        {
          functionResult: {
            actionGroup: "billing",
            function: "run_script",
            agentId: "agent_1",
            responseBody: { TEXT: { body: "500" } },
          },
        },
      ])
      expect(sandbox.calls).toEqual([{ code: "return 1" }])
    })

    it("asks for another prompt when the parameters of the script tool are wrong", async () => {
      const shapeMode = new BedrockAgentsShapeMode()
      const script: InvocationInputMember = {
        functionInvocationInput: { actionGroup: "shapemode", function: "run_script" },
      }
      const [result] = (await shapeMode.handleReturnControl(returnControl(script), () => ""))
        .returnControlInvocationResults
      expect(result?.functionResult?.responseState).toBe("REPROMPT")
      expect(textOf(result)).toContain("Invalid input")
    })
  })

  it("keeps every other field of a result it shapes", async () => {
    const result = await new BedrockAgentsShapeMode().handleInvocationResult("inv_7", {
      apiResult: {
        actionGroup: "billing",
        httpStatusCode: 201,
        responseBody: { "application/json": { body: largeRows, images: [] } },
      },
    })
    expect(result.apiResult).toMatchObject({ actionGroup: "billing", httpStatusCode: 201 })
    const content = result.apiResult?.responseBody?.["application/json"]
    expect(content?.images).toEqual([])
    expect(JSON.parse(content?.body ?? "").path).toBe("tool-results/inv_7")
  })

  it("keeps the files of each scope apart, on the same file system", async () => {
    const fileSystem = new RecordingFileSystem()
    const shapeMode = new BedrockAgentsShapeMode({ fileSystem, sandbox: new FakeSandbox(lengthOf("inv_1")) })
    const first = shapeMode.scope("session-a")
    const second = shapeMode.scope("session-b")

    await handle(first, largeRows)
    expect([...fileSystem.data.keys()]).toEqual(["tool-results/session-a/inv_1"])
    expect(first.actionGroup).toEqual(shapeMode.actionGroup)

    const script = functionInput("run_script", [{ name: "code", value: "x" }])
    expect(textOf(await handle(first, "", script))).toBe("500")
    expect(textOf(await handle(second, "", script))).toContain("Script failed")
  })
})
