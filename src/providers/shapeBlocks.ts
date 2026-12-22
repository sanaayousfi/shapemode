import type { ShapeMode } from "../core/ShapeMode.js"
import type { ToolFile } from "../core/types.js"

/**
 * The text of a piece of a tool result, and how to put a new text back in its place.
 */
export type BlockText<Block> = {
  text: string
  withText: (text: string) => Block
}

/**
 * How an adapter reads the pieces of a tool result, in the format of its provider or framework.
 */
export type BlockFormat<Block> = {
  /**
   * The file a piece holds, or `undefined` when it holds none or only points to one.
   */
  readFile: (block: Block) => ToolFile | undefined

  /**
   * The text a piece holds, or `undefined` when it's something else.
   */
  readText: (block: Block) => BlockText<Block> | undefined

  /**
   * A new piece of text, to stand where a file was.
   */
  toText: (text: string) => Block
}

/**
 * Passes a tool result that comes as a list of pieces through shape mode. Every adapter does it the same way:
 *
 * - Files first. Each one is saved and replaced, where it was, by a piece of text that describes it.
 *   The other pieces stay as they are. A single file is saved under `id`, several under `<id>/1`, `<id>/2`...
 *   in the order the tool gave them. A file we didn't save stays in the result.
 * - Without a file, a list that holds a single piece of text is handled like a plain text. Several pieces
 *   are left alone: there's no single text we could describe with a schema.
 *
 * Resolves to the new list, or to `undefined` when the result stays as it is.
 */
export async function shapeBlocks<Block>(
  shapeMode: ShapeMode,
  id: string,
  blocks: readonly Block[],
  format: BlockFormat<Block>,
): Promise<Block[] | undefined> {
  const files = blocks.map(format.readFile)
  const count = files.filter((file) => file !== undefined).length

  if (count > 0) {
    const content: Block[] = []
    let position = 0
    let stored = 0
    for (const [index, block] of blocks.entries()) {
      const file = files[index]
      if (file === undefined) {
        content.push(block)
        continue
      }
      position++
      const outcome = await shapeMode.handleToolFile(count === 1 ? id : `${id}/${position}`, file)
      if (!outcome.stored) {
        content.push(block)
        continue
      }
      stored++
      content.push(format.toText(outcome.content))
    }
    return stored === 0 ? undefined : content
  }

  const [block, ...others] = blocks
  const blockText = block === undefined || others.length > 0 ? undefined : format.readText(block)
  if (blockText === undefined) {
    return undefined
  }
  const outcome = await shapeMode.handleToolResult(id, blockText.text)
  return outcome.stored ? [blockText.withText(outcome.content)] : undefined
}

/**
 * Passes a tool result that is a plain text through shape mode. Resolves to the text the model should
 * receive in its place, or to `undefined` when the result stays as it is.
 */
export async function shapeText(shapeMode: ShapeMode, id: string, text: string): Promise<string | undefined> {
  const outcome = await shapeMode.handleToolResult(id, text)
  return outcome.stored ? outcome.content : undefined
}
