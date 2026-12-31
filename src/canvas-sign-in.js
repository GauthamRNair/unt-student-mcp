import { formWith, targetOf, walk } from "./plain-sign-in.js";

const HOME = "https://unt.instructure.com";
const BROKER = "https://sso.canvaslms.com";
// UNT's own address at Instructure's sign-in service.
const IDENTITY = "https://111a296d-3e92-44b1-9d7e-e70456b79a40.iad.login.instructure.com";
const MICROSOFT = "https://login.microsoftonline.com";
const ACCOUNT = "/api/v1/users/self";
const REQUEST_MS = 15_000;

const AUTHENTICATE = `${IDENTITY}/am/json/realms/root/realms/alpha/authenticate`;
const HEADERS = { Accept: "application/json", "Accept-API-Version": "protocol=1.0,resource=2.1", "X-Requested-With": "unt-student-mcp" };
// The service's name for its login. It has a version in it, so a new one is looked up when this one is refused.
let journey = "inst-meta-login-v2_20";
const JOURNEY = /inst-meta-login[\w-]*/;

// Microsoft shows these only after the right password. The browser takes over from there.
const AFTER_PASSWORD = new Set(["ConvergedTFA", "ConvergedProofUpRedirect", "ConvergedChangePassword"]);

async function answerOf(request) {
  const response = await request;
  const [status, text] = [response.status(), await response.text()];
  await response.dispose();
  return { status, text };
}

/** The data that a script on Microsoft's pages draws them from, or null. */
export function configOf(html) {
  try {
    return JSON.parse(/\$Config=(\{.*?\});\s*\n/s.exec(html)[1]);
  } catch {
    return null;
  }
}

// What the script of the service's own page does: ask how to sign in, and later continue from there.
async function authenticate(http, { url, root }, step) {
  const goto = new URL(url.searchParams.get("goto"));
  const send = () => {
    goto.searchParams.set("service", journey);
    const query = new URLSearchParams(url.search);
    query.delete("realm");
    query.set("goto", goto.href);
    query.set("orgId", goto.searchParams.get("org_id") ?? "");
    query.set("authProviderId", goto.searchParams.get("authentication_provider") ?? "");
    // Without this, the way to Microsoft leads through a much slower server.
    query.set("targetDomain", goto.searchParams.get("target_domain") ?? "");
    query.set("authIndexType", "service");
    query.set("authIndexValue", journey);
    const headers = { ...HEADERS, "Content-Type": "application/json" };
    return answerOf(http.post(`${AUTHENTICATE}?${query}`, { data: step ?? "", headers, timeout: REQUEST_MS, maxRedirects: 0 }));
  };
  let answer = await send();
  if (answer.status === 400 && !step) {
    const name = await findJourney(http, { url, root });
    if (!name || name === journey) return null;
    journey = name;
    answer = await send();
  }
  return answer.status === 200 ? JSON.parse(answer.text) : null;
}

async function findJourney(http, { url, root }) {
  const links = root.all((e) => e.tag === "script" || e.tag === "link").map(({ attributes }) => attributes.src ?? attributes.href);
  for (const link of links.filter((link) => link?.endsWith(".js"))) {
    const address = new URL(link, url);
    if (address.origin !== IDENTITY) continue;
    const { text } = await answerOf(http.get(address.href, { timeout: REQUEST_MS, maxRedirects: 0 }));
    const name = JOURNEY.exec(text)?.[0];
    if (name) return name;
  }
  return null;
}

// Two pages on Canvas's shared server only pass the visitor on to UNT's Canvas, and take seconds to do it.
function skipBroker({ origin, pathname, searchParams }) {
  if (origin !== BROKER) return null;
  if (pathname === "/login/oauth2/callback") {
    const kept = ["code", "state"].map((name) => [name, searchParams.get(name) ?? ""]);
    return `${HOME}${pathname}?${new URLSearchParams(kept)}`;
  }
  const target = searchParams.get("target") ?? "";
  return pathname === "/delegated_auth_pass_through" && target.startsWith(`${HOME}/`) ? target : null;
}

/**
 * Signs in to Canvas with plain requests: from Canvas through Instructure's sign-in service to
 * Microsoft, and back the same way. Resolves to an address in Canvas, or to null as soon as
 * anything is different. The rest gives the saved login, and is told when it is sent and what became of it.
 */
export function signInDirectly(http, { login, sending, accepted, rejected, askedAgain }) {
  let sent = false;
  let stayed = false;
  let through = false;
  // What Instructure's service wants back after Microsoft is done.
  let step = null;

  const atIdentity = async (page) => {
    const { searchParams, pathname } = page.url;
    if (pathname !== "/" || !URL.canParse(searchParams.get("goto") ?? "")) return null;
    // A new sign-in, right after Microsoft confirmed one.
    if (through && !searchParams.has("responsekey")) return void (await askedAgain());
    if (searchParams.has("responsekey") !== Boolean(step)) return null;
    const answer = await authenticate(http, page, step);
    if (step) return answer?.tokenId && answer.successUrl ? { open: answer.successUrl } : null;
    const output = answer?.callbacks?.find(({ type }) => type === "RedirectCallback")?.output ?? [];
    const { redirectUrl, redirectMethod } = Object.fromEntries(output.map(({ name, value }) => [name, value]));
    if (!redirectUrl || redirectMethod !== "GET") return null;
    step = answer;
    return { open: redirectUrl };
  };

  const atMicrosoft = async (page) => {
    if (through) return void (await askedAgain());
    const result = formWith(page, "SAMLResponse");
    if (result) {
      if (targetOf(page, result).origin !== HOME) return null;
      through = true;
      // Microsoft may remember an earlier sign-in, and then doesn't want the password.
      await accepted();
      return { form: result };
    }
    const config = configOf(page.html);
    if (!config) return null;
    const target = new URL(config.urlPost ?? "", page.url);
    // The page's own script puts this form together.
    const form = (fields) => ({
      send: target.href,
      fields: { ctx: config.sCtx, canary: config.canary, hpgrequestid: config.sessionId, flowToken: config.sFT, i19: "0", ...fields },
    });
    if (sent && AFTER_PASSWORD.has(config.pgid)) return void (await accepted());
    if (target.origin !== MICROSOFT || !config.sFT || !config.sCtx) return null;
    if (config.pgid === "KmsiInterrupt" && sent && !stayed) {
      stayed = true;
      await accepted();
      // "Yes" to staying signed in, as in the browser.
      return form({ LoginOptions: "1", type: "28" });
    }
    if (config.pgid !== "ConvergedSignIn") return null;
    if (sent) return void (await rejected());
    const { user, password } = await login();
    sent = true;
    await sending();
    return form({ login: user, loginfmt: user, passwd: password, type: "11", LoginOptions: "3", ps: "2", NewUser: "1", fspost: "0", isSignupPost: "0" });
  };

  const next = async (page) => {
    if (page.url.origin === IDENTITY) return atIdentity(page);
    if (page.url.origin === MICROSOFT) return atMicrosoft(page);
    if (page.url.origin !== HOME) return null;
    const form = formWith(page, "SAMLResponse");
    if (form) return { form };
    return through && page.url.pathname === ACCOUNT ? { result: HOME } : null;
  };
  // Anything else on the way, such as Duo, comes only after the password was right.
  const leaves = ({ host }) => (sent && host.endsWith(".duosecurity.com") ? accepted() : null);
  // The dashboard takes over a second, and this shows as well that the sign-in got through.
  const instead = (url) => {
    const to = new URL(skipBroker(url) ?? url);
    return through && to.origin === HOME && to.pathname === "/" ? `${HOME}${ACCOUNT}` : to.href;
  };
  return walk(http, `${HOME}/login/saml`, { origins: [HOME, IDENTITY, BROKER, MICROSOFT], next, leaves, instead });
}
