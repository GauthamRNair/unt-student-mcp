import { z } from "zod";
import { toCentral } from "./dates.js";
import { UntError, withoutPrivateData } from "./errors.js";

export const fresh = z
  .boolean()
  .default(false)
  .describe("Read the site again now instead of using an answer from the last 5 minutes. Use this when the user wants the latest or has just changed something.");

/** Like `reply`, for a recent answer. One from memory comes with a note that says when it was read. */
export async function replyWithRecent(read, present = (value) => value) {
  let readAt = null;
  const result = await reply(async () => {
    const answer = await read();
    readAt = answer.readAt;
    return present(answer.value);
  });
  if (readAt !== null && !result.isError) {
    const text = `This was read from the site at ${toCentral(new Date(readAt).toISOString())}. Set fresh to true to read it again now.`;
    result.content.push({ type: "text", text });
  }
  return result;
}

/** Turns the result of `work` into an MCP tool result. It has no indentation, which would only make the answer longer. */
export async function reply(work) {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await work()) }] };
  } catch (error) {
    const text = error instanceof UntError ? error.message : `Unexpected error: ${withoutPrivateData(error.message)}`;
    return { isError: true, content: [{ type: "text", text }] };
  }
}
