import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { launchBrowser, NO_RESPONSE, passOver } from "./browser.js";
import { openHttp } from "./direct.js";
import { SignInLoop, SignInRequired, UntError, withoutPrivateData } from "./errors.js";
import { MicrosoftLogin } from "./microsoft-login.js";
import { openPage, whyUnreachable } from "./open.js";
import { isAskedAgain, submitLogin } from "./saved-login.js";

const POLL_MS = 500;
const HIDDEN_POLL_MS = 100;
// How long a hidden page may sit on another site before it counts as a login page.
const REDIRECT_MS = 8_000;
const CLOSE_MS = 5_000;
// How long a hidden sign-in may stay on one page before it is given up.
const STUCK_MS = 30_000;
// How long the student has to approve it, and how soon a waiting tool says so.
const APPROVE_MS = 2 * 60_000;
const SAY_APPROVE_MS = 15_000;
// A blank page normally opens within a second or two. The last try gets twice as long, for a busy computer.
const BLANK_PAGE_MS = 10_000;

const PAGE_REPLACED = /context was destroyed|another navigation|page is navigating|ERR_ABORTED/;

const hostOf = (url) => new URL(url).host;

const APPROVAL = Symbol("approval");

const loopOf = ({ name }) =>
  new SignInLoop(
    `${name} asked for the sign-in again after it was submitted. ` +
      "The cause isn't known. If the user is on a VPN, turning it off may help. " +
      "Don't retry more than once, because repeated sign-ins can lock the account."
  );

// For a tool call that can't wait any longer.
const whatToWaitFor = ({ source: { name }, window, approving }) =>
  window
    ? `A browser window is open for signing in to ${name}. Ask the user to finish signing in there, then call this tool again.`
    : approving
      ? `${name} wants the user to approve the sign-in, usually with a Duo request on their phone. Ask them to approve it if they are signing in right now, then call this tool again.`
      : `Still signing in to ${name} with the saved login. Nothing is needed from the user. Call this tool again.`;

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
 * Reading never opens a window. If a site wants a sign-in, a saved login is used out of
 * sight. Without one, the read fails and says how to sign in. Only signIn opens a window,
 * where the student signs in by hand. Cookies are held in memory, so quitting the MCP
 * client ends the session, unless a SavedSignIn keeps the one for Canvas.
 *
 * A source describes one kind of read:
 *   name, url        what messages call the site, and the page to read
 *   site             what the sign_in tool calls it
 *   createReader     returns a function that is called with the page until it returns a value
 *   reopen           later reads start from the page that was read last, not from `url`
 *   readDirectly     reads the site without a browser. Throws SignInRequired to leave it to the browser
 *   checkDirect      readDirectly has to match the browser once before it is used
 *   findAddress      gives the address to read directly, if it isn't the page's own
 *   signInUrl        where a sign-in starts, if not at `url`
 *   passOver         a page that isn't needed on the way, and the address to open instead
 *   signInDirectly   tries a saved login without a browser first. The browser can take over with the same cookies
 *   login            where a saved login may be used. Without it, the student always signs in by hand
 */
export class Session {
  #cookies;
  // Where each signed-in site was last read.
  #signedIn = new Map();
  #signIn = null;
  // Sites whose sign-in didn't get through without a browser.
  #needBrowser = new Set();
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
      connect: openHttp,
      prepare: async () => {},
      // A SavedSignIn, if the student wants to stay signed in to Canvas after quitting.
      saved: null,
      // A SavedLogin, for the sites that end every session after a short time.
      login: null,
      canvasLogin: null,
      stuckAfter: STUCK_MS,
      sayApproveAfter: SAY_APPROVE_MS,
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

  /** Opens a window for signing in, unless the site still accepts the current session. */
  async signIn(source) {
    await this.read(source, { window: true });
  }

  /** A background read never signs in, not even with a saved login. It fails with SignInRequired instead. */
  async read(source, { background = false, window = false } = {}) {
    const replyBy = Date.now() + this.#options.replyWithin;
    const inTime = (promise) =>
      Promise.race([
        promise.then((value) => ({ value })),
        sleep(Math.max(0, replyBy - Date.now()), null, { ref: false }),
      ]);

    for (;;) {
      this.#reportLoop(source);
      const attempt = await inTime(this.#tryWithoutSignIn(source, { background, window }));
      if (!attempt) throw new UntError(`${source.name} is taking too long to respond. Try again in a minute.`);
      if (attempt.value) return attempt.value.result;

      if (background) throw new SignInRequired(`${source.name} needs a sign-in.`);
      const signIn = this.#signIn;
      if (!signIn) continue;
      const ours = signIn.source === source;
      // Once the student has been asked to approve it, the next call waits for the result.
      const result = ours ? signIn.result : signIn.result.catch(() => {});
      const finished = await inTime(Promise.race([result, ...(signIn.approving ? [] : [signIn.approval])])).catch((error) => {
        this.#loop = null;
        throw error;
      });
      if (!finished || finished.value === APPROVAL) throw new SignInRequired(whatToWaitFor(signIn));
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
    if (signIn) signIn.cancelled = true;
    await signIn?.http?.dispose().catch(() => {});
    await Promise.all([...this.#browsers].map(close));
    await signIn?.result.catch(() => {});
    this.#forgetHttp();
    this.#cookies = undefined;
    this.#signedIn.clear();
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
  async #tryWithoutSignIn(source, options) {
    if (this.#isSaved(source)) await (this.#restored ??= this.#restore(source));
    const signingIn = this.#signIn?.source.name === source.name;
    if (source.readDirectly && this.#signedIn.has(source.name) && !signingIn) {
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

  // Resolves to null when a sign-in is under way, including one this call started.
  #tryHidden(source, { background, window }) {
    const run = this.#queue.then(async () => {
      if (this.#signIn) return null;
      // There is no session to find yet, and looking for one can take a long time.
      if (!this.#signedIn.has(source.name)) {
        if (!background) await this.#startSignIn(source, { window });
        return null;
      }
      try {
        return { result: await this.#visit(source) };
      } catch (error) {
        if (!(error instanceof SignInRequired)) throw error;
        if (!background) await this.#startSignIn(source, { window });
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

  async #startSignIn(source, { window }) {
    const saved = window ? null : this.#loginFor(source);
    if (!window && !(await saved?.isUsable())) throw this.#needsStudent(source);
    let askForApproval;
    const approval = new Promise((resolve) => (askForApproval = () => resolve(APPROVAL)));
    const signIn = { source, window, approval, askForApproval, approving: false };
    const result = this.#signInTo(source, { signIn, saved }).finally(() => {
      this.#signIn = null;
    });
    result.catch((error) => {
      if (error instanceof SignInLoop) this.#loop = { name: source.name, error };
    });
    signIn.result = result;
    this.#signIn = signIn;
  }

  async #signInTo(source, { signIn, saved }) {
    if (saved && source.signInDirectly && !this.#needBrowser.has(source.site)) {
      const { address, failed } = await this.#signInDirectly(source, { signIn, saved });
      const read = address && (await this.#readDirectly(source));
      if (read) return read;
      // Trying it again would only take longer, and with Duo it would ask the student twice.
      if (!address && !failed) this.#needBrowser.add(source.site);
    }
    return this.#visit(source, { signIn, saved });
  }

  // Resolves to the address to read from, or to none if the browser has to do it. `failed` means
  // that the connection did. The password is sent once. The browser may use it again only if it
  // hasn't been sent or was accepted.
  async #signInDirectly(source, { signIn, saved }) {
    // Reading the saved login can take seconds, so the way to the login page starts in the meantime.
    const loading = saved.load();
    let missing = false;
    const login = async () => {
      const found = await loading;
      missing = !found;
      if (missing || signIn.cancelled) throw new Error("no login");
      return found;
    };
    let state = "unused";
    const became = (what, tell) => async () => {
      state = what;
      await tell();
    };
    let address = null;
    let failed = false;
    let http;
    try {
      http = await this.#options.connect(this.#cookies ?? { cookies: [], origins: [] });
      signIn.http = http;
      if (signIn.cancelled) throw new Error("stopped");
      address = await source.signInDirectly(http, {
        login,
        sending: became("sent", saved.trying),
        accepted: became("accepted", saved.accepted),
        rejected: became("rejected", saved.rejected),
        // It stays unused for a while, like after any sign-in that didn't finish.
        askedAgain: became("asked again", saved.trying),
      });
      const cookies = await http.storageState();
      if (state === "accepted") {
        this.#cookies = cookies;
        signIn.accepted = true;
        if (this.#isSaved(source)) this.#options.saved.save(cookies.cookies, { now: true });
      }
    } catch {
      // The browser finds out what is wrong, and can explain it. This error could quote the cookies.
      failed = true;
    }
    // The first read uses the connections of the sign-in, because new ones take most of a second.
    const kept = address && !signIn.cancelled ? http : null;
    if (!kept) await http?.dispose().catch(() => {});
    if (signIn.cancelled) throw new UntError("The sign-in was stopped.");
    if (missing) throw this.#needsStudent(source);
    if (state === "asked again") throw loopOf(source);
    if (state === "sent" || state === "rejected") {
      throw this.#needsStudent(source, state === "sent" ? " The saved login was sent, but the site didn't answer as expected." : "");
    }
    this.#forgetHttp();
    if (kept) this.#http = { ready: Promise.resolve(kept), reads: 0 };
    // These addresses gave the same as the browser on the real sites, so they aren't compared again.
    if (address) this.#signedIn.set(source.name, { address, reader: source.createReader, agreed: true });
    return { address, failed };
  }

  #needsStudent(source, why = "") {
    const saved = this.#loginFor(source);
    return new SignInRequired(
      `The user isn't signed in to ${source.name}.${why}${saved?.note ?? ""} ` +
        `Ask whether they want to sign in now. If they do, call sign_in with site "${source.site}", which opens a browser window on their computer.` +
        // Only offered where a login can be saved, and not again once there is one.
        (saved && !saved.note && !why ? ` To skip this in future, they can save their login with ${saved.flag}, as the README explains.` : "")
    );
  }

  // Without a signIn, it only reads. Its window decides whether the student can see the browser.
  async #visit(source, { signIn, saved } = {}) {
    const { readTimeout, signInTimeout, grace } = this.#options;
    const headless = !signIn?.window;
    const timeout = signIn ? signInTimeout : readTimeout;
    // Reading the saved login takes about a second, and so does starting the browser. Loading never fails.
    const loading = saved?.load();
    const { browser, context, page } = await this.#openBrowser({ headless });
    const login = await loading;

    let expired = false;
    // Closing the browser is the only way to stop a page that has frozen.
    const limit = setTimeout(() => {
      expired = true;
      close(browser);
    }, timeout + grace);

    try {
      if (saved && !login) throw this.#needsStudent(source);
      const value = await this.#poll(page, source, { signIn, saved, login, deadline: Date.now() + timeout });
      this.#cookies = await context.storageState();
      if (this.#isSaved(source)) this.#options.saved.save(this.#cookies.cookies, { now: Boolean(signIn) });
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

  async #poll(page, source, { signIn: current, saved, login, deadline }) {
    const site = hostOf(source.url);
    const last = this.#signedIn.get(source.name);
    const read = source.createReader(last?.value, this.#plans);
    let awaySince = null;
    const microsoft = login && source.login.microsoft ? new MicrosoftLogin(login) : null;
    // A saved login is only ever sent once.
    let use = login ? "ready" : null;
    let movedAt = Date.now();
    // Set while the site waits for the student to approve the sign-in, such as with Duo.
    let approveBy = null;
    const waitForApproval = () => {
      if (approveBy) return;
      approveBy = Date.now() + APPROVE_MS;
      current.approving = true;
      sleep(this.#options.sayApproveAfter, null, { ref: false }).then(current.askForApproval);
    };
    const unknownPage = () => this.#needsStudent(source, " The saved login didn't get through, because the site showed a page this server doesn't know.");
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
      if (frame === page.mainFrame()) movedAt = Date.now();
      if (signIn === "returned" && frame === page.mainFrame() && hostOf(frame.url()) !== site) signIn = "away";
    });

    if (source.passOver) await passOver(page, source.passOver);
    const reopened = !current && source.reopen && last?.address;
    // The sign-in page would ask for the login again, even right after it was accepted.
    const signInUrl = current && !current.accepted ? source.signInUrl : null;
    await this.#open(page, source, reopened || signInUrl || source.url);
    while (Date.now() < deadline) {
      let value;
      try {
        if (await page.locator('input[type="password"]').first().isVisible()) {
          if (!current) throw new SignInRequired(`${source.name} needs a sign-in.`);
          if (hostOf(page.url()) !== site) {
            if (signIn === "start") signIn = "asked";
            if (signIn === "away") {
              throw loopOf(source);
            }
          }
          if (!microsoft && use === "sent" && (await isAskedAgain(page))) {
            await saved.rejected();
            throw this.#needsStudent(source);
          }
          if (!microsoft && use === "ready" && new URL(page.url()).origin === source.login.origin) {
            await saved.trying();
            use = "sent";
            if (!(await submitLogin(page, source.login, login))) {
              await saved.accepted();
              throw unknownPage();
            }
          }
        }
        const step = await microsoft?.look(page);
        if (step === "rejected") {
          await saved.rejected();
          throw this.#needsStudent(source);
        } else if (step === "verify") {
          waitForApproval();
        } else if (step) {
          if (use === "ready") await saved.trying();
          use = "sent";
          await microsoft.take(page, step);
        }
        value = await read(page);
        if (value && use === "sent") await saved.accepted();
      } catch (error) {
        // Redirects can replace the page while it is being read.
        if (error instanceof UntError || !PAGE_REPLACED.test(error.message)) throw error;
      }
      if (value) return value;

      if (login) {
        // Duo is for the student to answer.
        if (hostOf(page.url()).endsWith(".duosecurity.com")) waitForApproval();
        if (approveBy && Date.now() > approveBy) throw this.#needsStudent(source, " The sign-in wasn't approved in time.");
        if (!approveBy && Date.now() - movedAt > this.#options.stuckAfter) throw unknownPage();
      }
      if (hostOf(page.url()) === site) awaySince = null;
      else awaySince ??= Date.now();
      if (!current && awaySince && Date.now() - awaySince > REDIRECT_MS) {
        throw new SignInRequired(`${source.name} needs a sign-in.`);
      }
      await page.waitForTimeout(current?.window ? POLL_MS : HIDDEN_POLL_MS);
    }

    if (!current && awaySince) throw new SignInRequired(`${source.name} needs a sign-in.`);
    throw new UntError(
      !current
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
