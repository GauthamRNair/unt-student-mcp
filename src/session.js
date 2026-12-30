import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { launchBrowser, NO_RESPONSE, showWindow } from "./browser.js";
import { SignInLoop, SignInRequired, UntError, withoutPrivateData } from "./errors.js";
import { MicrosoftLogin } from "./microsoft-login.js";
import { openPage, whyUnreachable } from "./open.js";
import { isAskedAgain, submitLogin } from "./saved-login.js";

const POLL_MS = 500;
const HIDDEN_POLL_MS = 100;
// How long a hidden page may sit on another site before it counts as a login page.
const REDIRECT_MS = 8_000;
const CLOSE_MS = 5_000;
// How long a sign-in with a saved login may stay on one page before its window is shown.
const SHOW_MS = 20_000;
<<<<<<< HEAD
// How long it may take in total. The window has to be there once a tool asks the user to finish in it.
const SHOW_ANYWAY_MS = 45_000;
// A blank page normally opens within a second or two.
=======
// A blank page normally opens within a second or two. The last try gets twice as long, for a busy computer.
>>>>>>> faster-first-reads
const BLANK_PAGE_MS = 10_000;

const PAGE_REPLACED = /context was destroyed|another navigation|page is navigating|ERR_ABORTED/;

const hostOf = (url) => new URL(url).host;

// Resolves to whether it closed. A frozen page can keep its context from closing.
const close = (target) =>
  Promise.race([
    target.close().then(
      () => true,
      () => false
    ),
    sleep(CLOSE_MS, false, { ref: false }),
  ]);

/**
 * Reads pages from UNT sites with the student's own browser session.
 *
 * The first read of each site opens a visible window where the student signs in.
 * Later reads use a hidden browser, and a window opens again only if the site asks
 * for a login. Cookies are held in memory only, so quitting the MCP client ends
 * the session.
 *
 * A source is { name, url, createReader, reopen, readDirectly, checkDirect }.
 * createReader returns a function that is called with the page until it returns a
 * value. With `reopen`, later reads start from the page that was read last, not from
 * `url`. readDirectly reads the site without a browser, and throws SignInRequired to
 * leave it to the browser. With `checkDirect`, it has to match the browser first.
 * findAddress can give the address to read directly, if it isn't the page's own.
 * A sign-in window starts at signInUrl, if there is one. afterSignIn makes requests that
 * the site is slow to answer the first time, so that later reads don't wait for them.
 * `login` says where a saved login may be used. Without it, the student always signs in by hand.
 * Canvas signs in at Microsoft, with a login of its own.
 */
export class Session {
  #cookies;
  // Where each signed-in site was last read.
  #signedIn = new Map();
  #signIn = null;
  // What is still being requested after a sign-in, by site.
  #following = new Map();
  #loop = null;
  #queue = Promise.resolve();
  #browsers = new Set();
  // Sends requests with the session cookies, for sites that can be read without a browser.
  #http = null;
  // What sources need to know to read faster next time, such as what a call requested. Emptied by signing out.
  #plans = new Map();
  // Runs once, before the first read of the site whose sign-in is saved.
  #restored = null;
  // The hidden browser, while it waits for the next read.
  #idle = null;
  #options;

  constructor(options = {}) {
    this.#options = {
      launch: launchBrowser,
      // Loaded when it is first needed, so that the server starts sooner.
      connect: async (storageState) => {
        const { request } = await import("playwright-core");
        return request.newContext({ storageState, userAgent: "unt-student-mcp" });
      },
      prepare: async () => {},
      // A SavedSignIn, if the student wants to stay signed in to Canvas after quitting.
      saved: null,
      // A SavedLogin, for the sites that end every session after a short time.
      login: null,
      canvasLogin: null,
      showAfter: SHOW_MS,
      readTimeout: 20_000,
      signInTimeout: 5 * 60_000,
      // Extra time to finish a read that has already started.
      grace: 20_000,
      // Many MCP clients give up on a tool call after 60 seconds.
      replyWithin: 50_000,
      blankPageTimeout: BLANK_PAGE_MS,
      loadTimeout: 30_000,
      // How long the hidden browser stays open after a read, ready for the next one.
      idleTimeout: 2 * 60_000,
      ...options,
    };
  }

  /** A background read never opens a sign-in window. It fails with SignInRequired instead. */
  async read(source, { background = false } = {}) {
    const replyBy = Date.now() + this.#options.replyWithin;
    const inTime = (promise) =>
      Promise.race([
        promise.then((value) => ({ value })),
        sleep(Math.max(0, replyBy - Date.now()), null, { ref: false }),
      ]);

    for (;;) {
      this.#reportLoop(source);
      const attempt = await inTime(this.#tryWithoutWindow(source, { background }));
      if (!attempt) throw new UntError(`${source.name} is taking too long to respond. Try again in a minute.`);
      if (attempt.value) return attempt.value.result;

      if (background) throw new SignInRequired(`${source.name} needs a sign-in.`);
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
            "Ask the user to finish signing in there, then call this tool again." +
            (this.#loginFor(signIn.source)?.note ?? "")
        );
      }
      if (ours) return finished.value;
    }
  }

  /** Ends every session, and deletes the saved sign-in. */
  async signOut() {
    await this.close();
    await this.#options.saved?.clear();
  }

  /** Closes everything that is open. A saved sign-in is kept for the next start. */
  async close() {
    const signIn = this.#signIn;
    this.#takeIdle();
    this.#restored = Promise.resolve();
    await Promise.all([...this.#browsers].map(close));
    await signIn?.result.catch(() => {});
    this.#forgetHttp();
    this.#cookies = undefined;
    this.#signedIn.clear();
    this.#following.clear();
    // A read still under way keeps the old one, so nothing it adds outlives the sign-out.
    this.#plans = new Map();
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

  // Reads without a browser don't wait their turn, not even for a sign-in to another site.
  async #tryWithoutWindow(source, options) {
    if (this.#isSaved(source)) await (this.#restored ??= this.#restore(source));
    const signingIn = this.#signIn?.source.name === source.name;
    if (source.readDirectly && this.#signedIn.has(source.name) && !signingIn) {
      await this.#following.get(source.name);
      const result = await this.#readDirectly(source);
      if (result) return { result };
    }
    return this.#tryHidden(source, options);
  }

  #loginFor({ login }) {
    if (!login) return null;
    return login.microsoft ? this.#options.canvasLogin : this.#options.login;
  }

  #isSaved(source) {
    return this.#options.saved?.host === hostOf(source.url);
  }

  // Whether the site still accepts the cookies shows in the first read, as with any session.
  async #restore(source) {
    if (!source.readDirectly || this.#signedIn.has(source.name)) return;
    const cookies = await this.#options.saved.load();
    if (!cookies || this.#signedIn.has(source.name)) return;
    const { cookies: current = [], origins = [] } = this.#cookies ?? {};
    this.#cookies = { cookies: [...current, ...cookies], origins };
    this.#forgetHttp();
    this.#signedIn.set(source.name, { address: source.url, reader: source.createReader, agreed: false });
  }

  // Resolves to null when a sign-in window is open, including one this call opened.
  #tryHidden(source, { background }) {
    const run = this.#queue.then(async () => {
      if (this.#signIn) return null;
      // There is no session to find yet, and looking for one can take a long time.
      if (!this.#signedIn.has(source.name)) {
        if (!background) this.#startSignIn(source);
        return null;
      }
      try {
        return { result: await this.#visit(source, { headless: true }) };
      } catch (error) {
        if (!(error instanceof SignInRequired)) throw error;
        if (!background) this.#startSignIn(source);
        return null;
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  // Resolves to null when only a browser can tell whether the session is still good.
  async #readDirectly(source) {
    const { connect, readTimeout, grace } = this.#options;
    const connection = (this.#http ??= { ready: connect(this.#cookies), reads: 0 });
    connection.reads += 1;
    const last = this.#signedIn.get(source.name);
    const tooLong = new UntError(`${source.name} is taking too long to respond. Try again in a minute.`);
    try {
      const http = await connection.ready;
      const value = await Promise.race([
        source.readDirectly(http, { plans: this.#plans, address: last.address }),
        sleep(readTimeout + grace, null, { ref: false }).then(() => {
          throw tooLong;
        }),
      ]);
      const cookies = await http.storageState();
      // The user may have signed out in the meantime.
      if (this.#http === connection) {
        this.#cookies = cookies;
        if (this.#isSaved(source)) this.#options.saved.save(cookies.cookies);
      }
      return this.#agrees(source, last, value) ? value : null;
    } catch (error) {
      if (error instanceof SignInRequired) return null;
      if (error === tooLong || !(error instanceof UntError)) this.#forgetHttp();
      if (error instanceof UntError) throw error;
      throw new UntError(`Could not read ${source.name}: ${withoutPrivateData(error.message)}`);
    } finally {
      connection.reads -= 1;
      if (this.#http !== connection) this.#closeHttp(connection);
    }
  }

  // A page can hold less before its scripts have run. So for sites that ask for it, reading
  // without a browser is used only once it has given the same as the browser did.
  #agrees(source, last, value) {
    if (!source.checkDirect || last.agreed) return true;
    // Another kind of read of the same site may have been the last one.
    last.agreed = last.reader === source.createReader && isDeepStrictEqual(value, last.value);
    return last.agreed;
  }

  #forgetHttp() {
    const connection = this.#http;
    this.#http = null;
    if (connection) this.#closeHttp(connection);
  }

  // Reads that are still using it finish first.
  #closeHttp({ ready, reads }) {
    if (!reads) ready.then((http) => http.dispose()).catch(() => {});
  }

  #startSignIn(source) {
    const result = this.#visit(source, { headless: false })
      .then((value) => {
        this.#follow(source);
        return value;
      })
      .finally(() => {
        this.#signIn = null;
      });
    result.catch((error) => {
      if (error instanceof SignInLoop) this.#loop = { name: source.name, error };
    });
    this.#signIn = { source, result };
  }

  // Nothing depends on this. If it fails, the next read makes the same request and explains the problem.
  #follow(source) {
    const last = this.#signedIn.get(source.name);
    if (!source.afterSignIn || !last) return;
    const connection = (this.#http ??= { ready: this.#options.connect(this.#cookies), reads: 0 });
    connection.reads += 1;
    const following = connection.ready
      .then((http) => source.afterSignIn(http, { plans: this.#plans, address: last.address }))
      .catch(() => {})
      .finally(() => {
        connection.reads -= 1;
        if (this.#http !== connection) this.#closeHttp(connection);
        if (this.#following.get(source.name) === following) this.#following.delete(source.name);
      });
    this.#following.set(source.name, following);
  }

  async #visit(source, { headless }) {
    const { readTimeout, signInTimeout, grace } = this.#options;
    const timeout = headless ? readTimeout : signInTimeout;
    // Reading the saved login takes about a second, and so does starting the browser. Loading never fails.
    const loading = headless ? null : this.#loginFor(source)?.load();
    const { browser, context, page } = await this.#openBrowser({ headless });
    const login = await loading;
    // Nothing needs the student yet, so the window stays out of the way.
    if (login) await showWindow(page, false);

    let expired = false;
    // Closing the browser is the only way to stop a page that has frozen.
    const limit = setTimeout(() => {
      expired = true;
      close(browser);
    }, timeout + grace);

    try {
      const value = await this.#poll(page, source, { headless, login, deadline: Date.now() + timeout });
      // storageState opens another window for a moment, which would bring up the minimized one.
      // None of the sites needs more than its cookies.
      this.#cookies = login
        ? { cookies: await context.cookies(), origins: this.#cookies?.origins ?? [] }
        : await context.storageState();
      if (this.#isSaved(source)) this.#options.saved.save(this.#cookies.cookies, { now: !headless });
      this.#forgetHttp();
      const address = (await source.findAddress?.(page)) ?? page.url();
      // A source that has to match the browser is compared with its own last answer, not with
      // another kind of read of the same site.
      const last = this.#signedIn.get(source.name);
      const compared = last && !source.checkDirect ? { value: last.value, reader: last.reader } : { value, reader: source.createReader };
      this.#signedIn.set(source.name, { address, agreed: last?.agreed ?? false, ...compared });
      return value;
    } catch (error) {
      if (error instanceof UntError) throw error;
      if (expired) throw new UntError(`${source.name} is taking too long to respond. Try again in a minute.`);
      if (!headless && page.isClosed()) {
        throw new UntError("The sign-in window was closed before sign-in finished.");
      }
      const reason = whyUnreachable(error.message);
      if (reason) throw new UntError(`Could not reach ${source.name}: ${reason}. Check the internet connection and try again.`);
      throw new UntError(`Could not read ${source.name}: ${withoutPrivateData(error.message)}`);
    } finally {
      clearTimeout(limit);
      if (headless && !expired && (await close(context))) this.#keep(browser);
      else await this.#discard(browser);
    }
  }

  async #discard(browser) {
    await close(browser);
    this.#browsers.delete(browser);
  }

  // Starting a browser is the slowest part of most reads. Each read still gets its
  // own context, so nothing from one is left for the next except the cookies above.
  #keep(browser) {
    const timer = setTimeout(() => {
      this.#idle = null;
      this.#discard(browser);
    }, this.#options.idleTimeout);
    timer.unref();
    // The next read's page is opened ahead of time. It stays blank and has no cookies until then.
    const blank = this.#openPage(browser, { headless: true });
    // A failure shows up when the page is needed.
    blank.catch(() => {});
    this.#idle = { browser, timer, blank };
  }

  async #openPage(browser, { headless }) {
    const context = await browser.newContext({ viewport: headless ? undefined : null });
    await this.#options.prepare(context, { headless });
    return { browser, context, page: await context.newPage() };
  }

  #takeIdle() {
    const idle = this.#idle;
    this.#idle = null;
    clearTimeout(idle?.timer);
    return idle;
  }

  // A browser can start and then never open a page. That one is given up on, and
  // the second try gets a different browser if there is one.
  async #openBrowser({ headless }) {
    const { launch, blankPageTimeout } = this.#options;
    let kept = headless ? this.#takeIdle() : null;
    for (let tries = 0; tries < 2; ) {
      const wasKept = Boolean(kept);
      const { browser, blank } = kept ?? { browser: await launch({ headless }) };
      kept = null;
      if (!wasKept) tries += 1;
      this.#browsers.add(browser);
      const open = async () => {
        const ready = await (blank ?? this.#openPage(browser, { headless }));
        if (this.#cookies) await ready.context.setStorageState(this.#cookies);
        return ready;
      };
      let opened;
      try {
        opened = await Promise.race([open(), sleep(blankPageTimeout * (tries === 2 ? 2 : 1), null, { ref: false })]);
      } catch (error) {
        if (error instanceof UntError) throw error;
        // A kept browser may have crashed or been ended since the last read.
        if (wasKept) continue;
        throw new UntError(`The browser closed before it could open a page: ${withoutPrivateData(error.message)}`);
      } finally {
        if (!opened) await this.#discard(browser);
      }
      if (opened) return opened;
      if (!wasKept) browser.markStalled?.();
    }
    throw new UntError(NO_RESPONSE);
  }

  async #poll(page, source, { headless, login, deadline }) {
    const site = hostOf(source.url);
    const last = this.#signedIn.get(source.name);
    const read = source.createReader(last?.value, this.#plans);
    let awaySince = null;
    const saved = this.#loginFor(source);
    const microsoft = login && source.login.microsoft ? new MicrosoftLogin(login) : null;
    // Goes from ready to sent and then done, because a saved login is only ever sent once.
    let use = login ? "ready" : "done";
    const showAnyway = Date.now() + SHOW_ANYWAY_MS;
    const nextShow = () => Math.min(Date.now() + this.#options.showAfter, showAnyway);
    let hiddenUntil = login ? nextShow() : 0;
    const show = async () => {
      if (hiddenUntil) await showWindow(page, true);
      hiddenUntil = 0;
    };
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
      if (hiddenUntil && frame === page.mainFrame()) hiddenUntil = nextShow();
      if (signIn === "returned" && frame === page.mainFrame() && hostOf(frame.url()) !== site) signIn = "away";
    });

    const reopened = headless && source.reopen && last?.address;
    await this.#open(page, source, reopened || (!headless && source.signInUrl) || source.url);
    while (Date.now() < deadline) {
      let value;
      try {
        if (await page.locator('input[type="password"]').first().isVisible()) {
          if (headless) throw new SignInRequired(`${source.name} needs a sign-in.`);
          if (!microsoft && use === "sent" && (await isAskedAgain(page))) {
            use = "done";
            await saved.rejected();
            await show();
          }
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
          if (!microsoft && use === "ready" && new URL(page.url()).origin === source.login.origin) {
            await saved.trying();
            use = "sent";
            if (!(await submitLogin(page, source.login, login))) {
              use = "done";
              await saved.accepted();
              await show();
            }
          }
        }
        const step = use === "done" ? null : await microsoft?.look(page);
        if (step === "rejected") {
          use = "done";
          await saved.rejected();
          await show();
        } else if (step === "verify") {
          await show();
        } else if (step) {
          if (use === "ready") await saved.trying();
          use = "sent";
          if (!(await microsoft.take(page, step))) await show();
        }
        value = await read(page);
        if (value && use === "sent") await saved.accepted();
      } catch (error) {
        // Redirects can replace the page while it is being read.
        if (error instanceof UntError || !PAGE_REPLACED.test(error.message)) throw error;
      }
      if (value) return value;

      // Duo is for the student to answer.
      if (hiddenUntil && (Date.now() > hiddenUntil || hostOf(page.url()).endsWith(".duosecurity.com"))) await show();
      if (hostOf(page.url()) === site) awaySince = null;
      else awaySince ??= Date.now();
      if (headless && awaySince && Date.now() - awaySince > REDIRECT_MS) {
        throw new SignInRequired(`${source.name} needs a sign-in.`);
      }
      await page.waitForTimeout(headless || hiddenUntil ? HIDDEN_POLL_MS : POLL_MS);
    }

    if (headless && awaySince) throw new SignInRequired(`${source.name} needs a sign-in.`);
    throw new UntError(
      headless
        ? `${source.name} opened, but the expected information wasn't there. The site may be down or may have changed.`
        : `The ${source.name} sign-in was not finished in time.`
    );
  }

  async #open(page, source, address) {
    const response = await openPage(page, address, { timeout: this.#options.loadTimeout }).catch((error) => {
      // A page that sends the browser on before it has loaded isn't a problem. The reader takes it from there.
      if (PAGE_REPLACED.test(error.message) && page.url().startsWith("https:")) return null;
      throw error;
    });
    if (response?.status() >= 500) {
      throw new UntError(`${source.name} is having problems (HTTP ${response.status()}). Try again later.`);
    }
  }
}
