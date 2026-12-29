import { UntError, withoutPrivateData } from "./errors.js";

/** Turns the result of `work` into an MCP tool result. */
export async function reply(work) {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await work(), null, 2) }] };
  } catch (error) {
    const text = error instanceof UntError ? error.message : `Unexpected error: ${withoutPrivateData(error.message)}`;
    return { isError: true, content: [{ type: "text", text }] };
  }
}
