import { describe, expect, it } from "vitest"
import { readAnthropicFile, readDataUrl, readOpenAIFile } from "../../src/providers/fileBlocks.js"

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255])
const base64 = "iVBORw0KGgoA/w=="
const text = "id,total\n1,20"
const bytesOf = (value: string): Uint8Array => new TextEncoder().encode(value)

/** A file as a reader gives it, with plain bytes so two of them compare. */
const read = (file: { data: Uint8Array; mimeType?: string | undefined } | undefined): unknown =>
  file && { data: new Uint8Array(file.data), mimeType: file.mimeType }

describe("readDataUrl", () => {
  it.each([
    [`data:image/png;base64,${base64}`, "image/png"],
    [`data:application/pdf;base64,${base64}`, "application/pdf"],
    [`data:text/plain;charset=utf-8;base64,${base64}`, "text/plain"],
    [`data:image/svg+xml;name=a.svg;charset=utf-8;base64,${base64}`, "image/svg+xml"],
    [`data:;base64,${base64}`, undefined],
  ])("reads the file in %s", (url, mimeType) => {
    expect(read(readDataUrl(url))).toEqual({ data: png, mimeType })
  })

  it("reads a file that holds new lines, and an empty one", () => {
    expect(read(readDataUrl("data:text/csv;base64,aWQs\ndG90YWw="))).toEqual({
      data: bytesOf("id,total"),
      mimeType: "text/csv",
    })
    expect(read(readDataUrl("data:text/csv;base64,"))).toEqual({ data: new Uint8Array(0), mimeType: "text/csv" })
  })

  it.each([
    ["a link", "https://example.com/chart.png"],
    ["a data URL that is not base64", "data:text/plain,hello"],
    ["a data URL with nothing after it", "data:"],
    ["text that only holds a data URL", `see data:image/png;base64,${base64}`],
    ["an empty string", ""],
    ["a number", 42],
    ["nothing", undefined],
    ["null", null],
    ["an object", { url: `data:image/png;base64,${base64}` }],
  ])("has no file for %s", (_label, url) => {
    expect(readDataUrl(url)).toBeUndefined()
  })
})

describe("readAnthropicFile", () => {
  it.each([
    ["an image", { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } }, "image/png"],
    [
      "a document",
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } },
      "application/pdf",
    ],
    ["an image whose format is not given", { type: "image", source: { type: "base64", data: base64 } }, "image/*"],
    [
      "an image whose format is not a string",
      { type: "image", source: { type: "base64", media_type: 1, data: base64 } },
      "image/*",
    ],
    ["a document whose format is not given", { type: "document", source: { type: "base64", data: base64 } }, undefined],
    [
      "a block that carries more",
      {
        type: "image",
        cache_control: { type: "ephemeral" },
        source: { type: "base64", media_type: "image/png", data: base64 },
      },
      "image/png",
    ],
  ])("reads %s given as base64", (_label, block, mimeType) => {
    expect(read(readAnthropicFile(block))).toEqual({ data: png, mimeType })
  })

  it("reads a document given as plain text", () => {
    const plain = { type: "document", source: { type: "text", media_type: "text/plain", data: text } }
    expect(read(readAnthropicFile(plain))).toEqual({ data: bytesOf(text), mimeType: "text/plain" })
    const untyped = { type: "document", source: { type: "text", data: text } }
    expect(read(readAnthropicFile(untyped))).toEqual({ data: bytesOf(text), mimeType: "text/plain" })
    const csv = { type: "document", source: { type: "text", media_type: "text/csv", data: text } }
    expect(read(readAnthropicFile(csv))).toEqual({ data: bytesOf(text), mimeType: "text/csv" })
  })

  it.each([
    ["an image given by a link", { type: "image", source: { type: "url", url: "https://example.com/a.png" } }],
    ["a document kept by Anthropic", { type: "document", source: { type: "file", file_id: "file_123" } }],
    ["a source of a kind we don't know, with data", { type: "image", source: { type: "content", data: base64 } }],
    ["a source whose data is not text", { type: "image", source: { type: "base64", data: png } }],
    ["a source with no data", { type: "image", source: { type: "base64" } }],
    ["an image with no source", { type: "image" }],
    ["an image whose source is not an object", { type: "image", source: base64 }],
    ["an image whose source is null", { type: "image", source: null }],
    ["a piece of text", { type: "text", text: "hello" }],
    ["another kind of block with a source", { type: "tool_result", source: { type: "base64", data: base64 } }],
    ["LangChain's own format", { type: "image", data: base64, mimeType: "image/png" }],
    ["OpenAI's format", { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } }],
    ["a string", "image"],
    ["nothing", undefined],
    ["null", null],
  ])("has no file for %s", (_label, block) => {
    expect(readAnthropicFile(block)).toBeUndefined()
  })
})

describe("readOpenAIFile", () => {
  const url = `data:image/png;base64,${base64}`
  const pdf = `data:application/pdf;base64,${base64}`

  it.each([
    ["an image", { type: "image_url", image_url: { url } }, "image/png"],
    ["an image with its detail", { type: "image_url", image_url: { url, detail: "high" } }, "image/png"],
    ["an image, the short way", { type: "image_url", image_url: url }, "image/png"],
    ["an image of the Responses API", { type: "input_image", image_url: url }, "image/png"],
    [
      "an image whose format is not given",
      { type: "image_url", image_url: { url: `data:;base64,${base64}` } },
      "image/*",
    ],
    ["a file", { type: "file", file: { filename: "report.pdf", file_data: pdf } }, "application/pdf"],
    ["a file of the Responses API", { type: "input_file", filename: "report.pdf", file_data: pdf }, "application/pdf"],
    ["a file whose format is not given", { type: "file", file: { file_data: `data:;base64,${base64}` } }, undefined],
  ])("reads %s", (_label, block, mimeType) => {
    expect(read(readOpenAIFile(block))).toEqual({ data: png, mimeType })
  })

  it.each([
    ["an image given by a link", { type: "image_url", image_url: { url: "https://example.com/a.png" } }],
    ["an image given by a link, the short way", { type: "image_url", image_url: "https://example.com/a.png" }],
    ["an image with no URL", { type: "image_url", image_url: {} }],
    ["an image with nothing", { type: "image_url" }],
    ["an image kept by OpenAI", { type: "input_image", file_id: "file_123" }],
    ["a file kept by OpenAI", { type: "file", file: { file_id: "file_123" } }],
    ["a file kept by OpenAI, in the Responses API", { type: "input_file", file_id: "file_123" }],
    ["a file given by a link", { type: "input_file", file_url: "https://example.com/a.pdf" }],
    ["a file whose content is not a data URL", { type: "file", file: { file_data: base64 } }],
    ["a file whose holder is not an object", { type: "file", file: pdf }],
    ["a piece of text", { type: "text", text: "hello" }],
    ["another kind of block with a data URL", { type: "audio", image_url: url }],
    ["LangChain's own format", { type: "file", data: base64, mimeType: "application/pdf" }],
    ["Anthropic's format", { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } }],
    ["a string", url],
    ["nothing", undefined],
    ["null", null],
  ])("has no file for %s", (_label, block) => {
    expect(readOpenAIFile(block)).toBeUndefined()
  })
})
