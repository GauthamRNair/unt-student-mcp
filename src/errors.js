/** An error whose message is written for the user and holds no private data. */
export class UntError extends Error {}

export class SignInRequired extends UntError {}

/** The sign-in was submitted, but the site asked for it again. */
export class SignInLoop extends UntError {}

// Browser errors can quote full addresses, and UNT puts session keys in them.
export function withoutPrivateData(message) {
  return String(message)
    .split("\n")[0]
    .replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/g, "$1");
}
