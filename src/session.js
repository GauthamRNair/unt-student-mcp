import { setTimeout as sleep } from "node:timers/promises";
import { launchBrowser } from "./browser.js";
import { SignInLoop, SignInRequired, UntError, withoutPrivateData } from "./errors.js";

const POLL_MS = 500;
// How long a hidden page may sit on another site before it counts as a login page.
const REDIRECT_MS = 8_000;
const CLOSE_MS = 5_000;

const UNREACHABLE = /ERR_(INTERNET|NAME|CONNECTION|NETWORK|ADDRESS|TIMED_OUT|EMPTY_RESPONSE|SOCKET)|Timeout \d+ms exceeded/;
const PAGE_REPLACED = /context was destroyed|another navigation|ERR_ABORTED/;

const hostOf = (url) => new URL(url).host;

// A frozen page can keep its context from closing.
const close = (target) =>
  Promise.race([target.close().catch(() => {}), sleep(CLOSE_MS, null, { ref: false })]);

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
  #loop = null;
  #queue = Promise.resolve();
  #browsers = new Set();
  #options;

  constructor(options = {}) {
    this.#options = {
      launch: launchBrowser,
      prepare: async () => {},
      readTimeout: 20_000,
      signInTimeout: 5 * 60_000,
      // Extra time to finish a read that has already started.
      grace: 20_000,
      // Many MCP clients give up on a tool call after 60 seconds.
      replyWithin: 50_000,
      ...options,
    };
  }

  async read(source) {
    const replyBy = Date.now() + this.#options.replyWithin;
    const inTime = (promise) =>
      Promise.race([
        promise.then((value) => ({ value })),
        sleep(Math.max(0, replyBy - Date.now()), null, { ref: false }),
      ]);

    for (;;) {
      this.#reportLoop(source);
      const attempt = await inTime(this.#tryHidden(source));
      if (!attempt) throw new UntError(`${source.name} is taking too long to respond. Try again in a minute.`);
      if (attempt.value) return attempt.value.result;

      const signIn = this.#signIn;
      if (!signIn) continue;
      const ours = signIn.source === source;
      const finished = await inTime(ours ? signIn.result : signIn.result.catch(() => {})).catch((error) => {
        this.#loop = null;
        throw error;
      });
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
    const signIn = this.#signIn;
    await Promise.all([...this.#browsers].map(close));
    await signIn?.result.catch(() => {});
    this.#cookies = undefined;
    this.#loop = null;
  }

  // A loop found after the caller stopped waiting is reported on the next call,
  // because opening another window would only repeat it.
  #reportLoop(source) {
    const loop = this.#loop;
    if (loop?.name !== source.name) return;
    this.#loop = null;
    throw loop.error;
  }

  // Resolves to null when a sign-in window is open, including one this call opened.
  #tryHidden(source) {
    const run = this.#queue.then(async () => {
      if (this.#signIn) return null;
      try {
        return { result: await this.#visit(source, { headless: true }) };
      } catch (error) {
        if (!(error instanceof SignInRequired)) throw error;
        this.#startSignIn(source);
        return null;
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  #startSignIn(source) {
    const result = this.#visit(source, { headless: false }).finally(() => {
      this.#signIn = null;
    });
    result.catch((error) => {
      if (error instanceof SignInLoop) this.#loop = { name: source.name, error };
    });
    this.#signIn = { source, result };
  }

  async #visit(source, { headless }) {
    const { launch, prepare, readTimeout, signInTimeout, grace } = this.#options;
    const timeout = headless ? readTimeout : signInTimeout;
    const browser = await launch({ headless });
    this.#browsers.add(browser);

    let page;
    let expired = false;
    // Closing the browser is the only way to stop a page that has frozen.
    const limit = setTimeout(() => {
      expired = true;
      close(browser);
    }, timeout + grace);

    try {
      const context = await browser.newContext({
        storageState: this.#cookies,
        viewport: headless ? undefined : null,
      });
      await prepare(context, { headless });
      page = await context.newPage();
      const value = await this.#poll(page, source, { headless, deadline: Date.now() + timeout });
      this.#cookies = await context.storageState();
      return value;
    } catch (error) {
      if (error instanceof UntError) throw error;
      if (expired) throw new UntError(`${source.name} is taking too long to respond. Try again in a minute.`);
      if (!headless && page?.isClosed()) {
        throw new UntError("The sign-in window was closed before sign-in finished.");
      }
      if (UNREACHABLE.test(error.message)) {
        throw new UntError(`Could not reach ${source.name}. Check the internet connection and try again.`);
      }
      throw new UntError(`Could not read ${source.name}: ${withoutPrivateData(error.message)}`);
    } finally {
      clearTimeout(limit);
      await close(browser);
      this.#browsers.delete(browser);
    }
  }

  async #poll(page, source, { headless, deadline }) {
    const site = hostOf(source.url);
    const read = source.createReader();
    let awaySince = null;
    // Goes from start to asked, submitted, returned and away. Redirects alone can't
    // show a loop: Canvas passes through its own site on the way to the login page.
    let signIn = "start";

    page.on("request", (request) => {
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
      const onSite = hostOf(request.url()) === site;
      if (signIn === "asked" && !onSite && request.method() === "POST") signIn = "submitted";
      else if (signIn === "submitted" && onSite) signIn = "returned";
    });
    page.on("framenavigated", (frame) => {
      if (signIn === "returned" && frame === page.mainFrame() && hostOf(frame.url()) !== site) signIn = "away";
    });

    await this.#open(page, source);
    while (Date.now() < deadline) {
      let value;
      try {
        if (await page.locator('input[type="password"]').first().isVisible()) {
          if (headless) throw new SignInRequired(`${source.name} needs a sign-in.`);
          if (hostOf(page.url()) !== site) {
            if (signIn === "start") signIn = "asked";
            if (signIn === "away") {
              throw new SignInLoop(
                `${source.name} asked for the sign-in again after it was submitted. ` +
                  "The cause isn't known. If the user is on a VPN, turning it off may help. " +
                  "Don't retry more than once, because repeated sign-ins can lock the account."
              );
            }
          }
        }
        value = await read(page);
      } catch (error) {
        // Redirects can replace the page while it is being read.
        if (error instanceof UntError || !PAGE_REPLACED.test(error.message)) throw error;
      }
      if (value) return value;

      if (hostOf(page.url()) === site) awaySince = null;
      else awaySince ??= Date.now();
      if (headless && awaySince && Date.now() - awaySince > REDIRECT_MS) {
        throw new SignInRequired(`${source.name} needs a sign-in.`);
      }
      await page.waitForTimeout(POLL_MS);
    }

    throw new UntError(
      headless
        ? `${source.name} opened, but the expected information wasn't there. The site may be down or may have changed.`
        : `The ${source.name} sign-in was not finished in time.`
    );
  }

  async #open(page, source) {
    const open = () => page.goto(source.url, { waitUntil: "domcontentloaded", timeout: 15_000 });
    const response = await open().catch((error) => {
      if (page.isClosed() || !UNREACHABLE.test(error.message)) throw error;
      return open();
    });
    if (response?.status() >= 500) {
      throw new UntError(`${source.name} is having problems (HTTP ${response.status()}). Try again later.`);
    }
  }
}
