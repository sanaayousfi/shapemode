/**
 * A script can throw anything, not only errors, and so can a file system. This message is shown to the model.
 */
export function toMessage(error: unknown): string {
  return typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error)
}
