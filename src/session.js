import { setTimeout as sleep } from "node:timers/promises";
import { launchBrowser } from "./browser.js";

const POLL_MS = 500;
// How long a hidden page may sit on another site before it counts as a login page.
const REDIRECT_MS = 8_000;

export class SignInRequired extends Error {}

const hostOf = (url) => new URL(url).host;

/**
 * Reads pages from UNT sites with the student's own browser session.
 *
 * Each read is first tried in a hidden browser. If the site asks for a login, a
 * visible window opens and the student signs in there. Cookies are held in
 * memory only, so quitting the MCP client ends the session.
 *
 * A source is { name, url, createReader }. createReader returns a function that
 * is called with the page until it returns a value.
 */
export class Session {
  #cookies;
  #signIn = null;
  #queue = Promise.resolve();
  #browsers = new Set();
  #options;

  constructor(options = {}) {
    this.#options = {
      launch: launchBrowser,
      prepare: async () => {},
      readTimeout: 20_000,
      signInTimeout: 5 * 60_000,
      // Many MCP clients give up on a tool call after 60 seconds.
      replyWithin: 50_000,
      ...options,
    };
  }

  async read(source) {
    const replyBy = Date.now() + this.#options.replyWithin;
    for (;;) {
      const attempt = await this.#tryHidden(source);
      if (attempt) return attempt.value;

      const signIn = this.#signIn;
      if (!signIn) continue;
      const ours = signIn.source === source;
      const outcome = ours ? signIn.result : signIn.result.catch(() => {});
      const finished = await Promise.race([
        outcome.then((value) => ({ value })),
        sleep(Math.max(0, replyBy - Date.now()), null, { ref: false }),
      ]);
      if (!finished) {
        throw new SignInRequired(
          `A browser window is open for signing in to ${signIn.source.name}. ` +
            "Ask the user to finish signing in there, then call this tool again."
        );
      }
      if (ours) return finished.value;
    }
  }

  async signOut() {
    this.#cookies = undefined;
    await Promise.all([...this.#browsers].map((browser) => browser.close().catch(() => {})));
    await this.#signIn?.result.catch(() => {});
    this.#cookies = undefined;
  }

  #enqueue(task) {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => {});
    return run;
  }

  // Resolves to null when a sign-in window is open, including one this call opened.
  #tryHidden(source) {
    return this.#enqueue(async () => {
      if (this.#signIn) return null;
      try {
        return { value: await this.#visit(source, { headless: true }) };
      } catch (error) {
        if (!(error instanceof SignInRequired)) throw error;
        this.#startSignIn(source);
        return null;
      }
    });
  }

  #startSignIn(source) {
    const result = this.#visit(source, { headless: false }).finally(() => {
      this.#signIn = null;
    });
    result.catch(() => {}); // The caller may already have been told to try again.
    this.#signIn = { source, result };
  }

  async #visit(source, { headless }) {
    const { launch, prepare, readTimeout, signInTimeout } = this.#options;
    const browser = await launch({ headless });
    this.#browsers.add(browser);
    try {
      const context = await browser.newContext({
        storageState: this.#cookies,
        viewport: headless ? undefined : null,
      });
      await prepare(context, { headless });
      const page = await context.newPage();
      const value = await this.#poll(page, source, {
        headless,
        deadline: Date.now() + (headless ? readTimeout : signInTimeout),
      });
      this.#cookies = await context.storageState();
      return value;
    } catch (error) {
      if (!headless && /has been closed/.test(error.message)) {
        throw new Error("The sign-in window was closed before sign-in finished.");
      }
      throw error;
    } finally {
      // Closing the page is instant, but Chrome can take seconds to exit. Don't wait for that.
      await Promise.all(browser.contexts().map((context) => context.close().catch(() => {})));
      browser
        .close()
        .catch(() => {})
        .finally(() => this.#browsers.delete(browser));
    }
  }

  async #poll(page, source, { headless, deadline }) {
    const site = hostOf(source.url);
    const read = source.createReader();
    let leftForLogin = false;
    let returned = false;
    let awaySince = null;

    page.on("request", (request) => {
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
      if (hostOf(request.url()) !== site) leftForLogin = true;
      else if (leftForLogin) returned = true;
    });

    await page.goto(source.url, { waitUntil: "domcontentloaded" });
    while (Date.now() < deadline) {
      let value;
      try {
        if (await page.locator('input[type="password"]').first().isVisible()) {
          if (headless) throw new SignInRequired(`${source.name} needs a sign-in.`);
          if (returned && hostOf(page.url()) !== site) {
            throw new SignInLoop(
              `UNT accepted the sign-in but ${source.name} asked for it again. ` +
                "A VPN can cause this. Turn it off and try again."
            );
          }
        }
        value = await read(page);
      } catch (error) {
        // Redirects can replace the page while it is being read.
        const navigating = /context was destroyed|another navigation|ERR_ABORTED|Failed to fetch/.test(error.message);
        if (error instanceof SignInRequired || error instanceof SignInLoop || !navigating) throw error;
      }
      if (value) return value;

      if (hostOf(page.url()) === site) awaySince = null;
      else awaySince ??= Date.now();
      if (headless && awaySince && Date.now() - awaySince > REDIRECT_MS) {
        throw new SignInRequired(`${source.name} needs a sign-in.`);
      }
      await page.waitForTimeout(POLL_MS);
    }

    throw new Error(
      headless
        ? `${source.name} did not load as expected. The site may be down or may have changed.`
        : `The ${source.name} sign-in was not finished in time.`
    );
  }
}

class SignInLoop extends Error {}
