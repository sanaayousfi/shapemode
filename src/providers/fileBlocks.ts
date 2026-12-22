import type { ToolFile } from "../core/types.js"

/**
 * The file formats of the model providers, read from plain objects: nothing here depends on a framework
 * or on a provider's SDK. Every adapter that can meet these formats uses the same readers. That's the case
 * of LangChain, which lets a tool answer in a provider's own format, and it will be the case of an adapter
 * written for a provider.
 *
 * A reader gives the file a piece holds, or `undefined` when the piece is something else or only points
 * to a file (a URL, the id of a file kept by the provider): there's no content for us to save then.
 */
type Block = Record<string, unknown>

function isBlock(value: unknown): value is Block {
  return typeof value === "object" && value !== null
}

/**
 * What we say of an image whose format was not given. It's still an image: that's what `storeImages` goes by.
 */
const ANY_IMAGE = "image/*"

/**
 * The file inside a `data:` URL, which is how OpenAI takes a file with its content: `data:image/png;base64,iVBOR...`.
 * Any other URL points to a file somewhere else.
 */
export function readDataUrl(url: unknown): ToolFile | undefined {
  const match = typeof url === "string" ? /^data:([^;,]*)(?:;[^,]*)?;base64,(.*)$/s.exec(url) : null
  if (match === null) {
    return undefined
  }
  const [, mimeType, data] = match as unknown as [string, string, string]
  return { data: Buffer.from(data, "base64"), mimeType: mimeType === "" ? undefined : mimeType }
}

/**
 * Anthropic's format: an `image` or a `document` with a `source`, which holds the content as base64 text
 * (`{ type: "base64", media_type, data }`) or, for a document, as plain text (`{ type: "text", data }`).
 */
export function readAnthropicFile(block: unknown): ToolFile | undefined {
  if (!isBlock(block) || (block.type !== "image" && block.type !== "document") || !isBlock(block.source)) {
    return undefined
  }
  const { type, data, media_type: given } = block.source
  if (typeof data !== "string") {
    return undefined
  }
  const mimeType = typeof given === "string" ? given : block.type === "image" ? ANY_IMAGE : undefined
  if (type === "base64") {
    return { data: Buffer.from(data, "base64"), mimeType }
  }
  if (type === "text") {
    return { data: new TextEncoder().encode(data), mimeType: mimeType ?? "text/plain" }
  }
  return undefined
}

/**
 * OpenAI's formats, where the content is always a `data:` URL:
 * - an image: `{ type: "image_url", image_url: { url } }`, or `{ type: "input_image", image_url }` in the Responses API,
 * - a file: `{ type: "file", file: { file_data } }`, or `{ type: "input_file", file_data }` in the Responses API.
 */
export function readOpenAIFile(block: unknown): ToolFile | undefined {
  if (!isBlock(block)) {
    return undefined
  }
  if (block.type === "image_url" || block.type === "input_image") {
    const image = block.image_url
    const file = readDataUrl(isBlock(image) ? image.url : image)
    return file === undefined ? undefined : { data: file.data, mimeType: file.mimeType ?? ANY_IMAGE }
  }
  if (block.type === "file" || block.type === "input_file") {
    return readDataUrl(isBlock(block.file) ? block.file.file_data : block.file_data)
  }
  return undefined
}
