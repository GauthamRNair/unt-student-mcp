const REPOSITORY = "https://github.com/GauthamRNair/unt-student-mcp";
const LATEST = `${REPOSITORY}/releases/latest`;
export const DOWNLOAD = `${LATEST}/download/unt-student-mcp.mcpb`;
const CHECK_EVERY_MS = 24 * 60 * 60_000;
const REQUEST_MS = 10_000;
// The first request of a process can hold everything else up for half a second.
const QUIET_MS = 2_000;

const numbers = (version) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);

/** Whether `version` is a newer release than `current`. Anything that isn't a plain release never is. */
export function isNewer(version, current) {
  const [a, b] = [numbers(version), numbers(current)];
  if (!a || !b) return false;
  const i = a.findIndex((n, i) => n !== b[i]);
  return i >= 0 && a[i] > b[i];
}

// GitHub answers with a redirect to the page of the latest release, so nothing has to be downloaded.
async function latestRelease() {
  const response = await fetch(LATEST, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(REQUEST_MS) });
  return /\/releases\/tag\/v([^/]+)$/.exec(response.headers.get("location"))?.[1];
}

/**
 * Tells the user when a newer version is out. It looks after the first call and then once a day,
 * once no tool has been busy for a moment, so that no call gets slower. The next call brings the
 * notice. Failing to look is never reported.
 */
export class Updates {
  #current;
  #how;
  #latest;
  #now;
  #quiet;
  #checkedAt = -Infinity;
  #newer = null;
  #busy = 0;
  #timer;

  constructor(current, { extension = false, tool = false, latest = latestRelease, now = Date.now, quiet = QUIET_MS } = {}) {
    this.#current = current;
    this.#latest = latest;
    this.#now = now;
    this.#quiet = quiet;
    this.#how = tool
      ? "Ask if they want it now, and if they agree, call the update tool."
      : extension
        ? `To update, they can download ${DOWNLOAD} and double-click it.`
        : `To update, they can run \`npm install --global git+${REPOSITORY}.git\` and restart the app.`;
  }

  /** Wraps a tool, so that its next successful answer brings the notice. */
  wrap(tool) {
    return async (...args) => {
      clearTimeout(this.#timer);
      this.#busy += 1;
      try {
        const result = await tool(...args);
        if (this.#newer && !result.isError) {
          result.content.push({ type: "text", text: this.#notice(this.#newer) });
          this.#newer = null;
        }
        return result;
      } finally {
        this.#busy -= 1;
        if (!this.#busy && this.#now() - this.#checkedAt >= CHECK_EVERY_MS) {
          this.#timer = setTimeout(() => this.#check(), this.#quiet).unref();
        }
      }
    };
  }

  #notice(version) {
    return (
      `UNT Student MCP ${version} is out, and this is ${this.#current}. After answering, tell the user in one sentence. ` +
      `${this.#how} What's new: ${REPOSITORY}/releases`
    );
  }

  #check() {
    this.#checkedAt = this.#now();
    this.#latest()
      .then((version) => {
        if (isNewer(version, this.#current)) this.#newer = version;
      })
      .catch(() => {});
  }
}
