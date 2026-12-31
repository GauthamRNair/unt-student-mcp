import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { request } from "playwright-core";

// Stand-ins for the UNT sites. Structure matches the real pages; all data is made up.
const document = (body) => `<!doctype html><body>${body}</body>`;
const page = (body) => ({ contentType: "text/html", body: document(body) });
// The real sites use 302s here, but Playwright would send the redirected request to the real site.
const redirect = (url) => page(`<script>location.replace(${JSON.stringify(url)})</script>`);

const PLAN = "https://mealplans.unt.edu";
const SSO = "https://sso.unt.edu/idp/profile/SAML2/Redirect/SSO";
const DUO = "https://example.duosecurity.com/prompt";
const MYUNT = "https://my.unt.edu";
const CANVAS = "https://unt.instructure.com";
const CANVAS_LOGIN = "https://example.iad.login.instructure.com/";
const CANVAS_BROKER = "https://sso.canvaslms.com";
const CANVAS_SSO = `${CANVAS_BROKER}/SAML2/Login`;
const MICROSOFT = "https://login.microsoftonline.com/example/saml2";
const IDENTITY = "https://111a296d-3e92-44b1-9d7e-e70456b79a40.iad.login.instructure.com";
const AUTHORIZE = `${IDENTITY}/am/oauth2/alpha/authorize?org_id=1&authentication_provider=2`;

const transaction = (when, description, amount) => `
  <tr><td class="jsa_month">${when}</td><td class="jsa_desc">${description}</td>
  <td class="jsa_amount"><span class="sr-only">Amount</span>${amount}<div>Transaction Balance $99.00</div></td></tr>`;

const balances = page(`
  <h3 class="table-heading">Flex</h3>
  <table><thead><tr><th>Date</th><th>Description</th><th>Amount</th></tr></thead><tbody>
    ${transaction("", "Current Balance", "$1,234.50")}
    ${transaction("1/12/2030 12:01PM", "Example Cafe &amp; Grill", "-$8.25")}
    ${transaction("1/11/2030 09:30AM", "Example Market", "-$3.00")}
  </tbody></table>
  <h3 class="table-heading">Meal Swipes</h3>
  <table><tbody>${transaction("", "Current Balance", "Unlimited")}</tbody></table>`);

// Links to only one of the accounts, so the rest have to come from the statement menu.
const planLinks = '<a href="statementnew.php?cid=338&amp;skey=x&amp;acct=4">Statements</a>';
const statementMenu = page(`<a href="statementdetail.php?cid=338&amp;skey=x&amp;acct=4">Flex</a>
  <a href="statementdetail.php?cid=338&amp;skey=x&amp;acct=7">Swipes</a>`);

// The date is a heading cell, as on the real page.
const statementRow = (when, description, amount, balance) => `<tr role="row">
  <th role="rowheader" scope="row" class="jsa_month"> ${when} </th><td role="cell" class="jsa_desc"> ${description} </td>
  <td role="cell" class="jsa_amount neg"> ${amount} <p class="jsa_data-bal"><span class="sr-only">Transaction Balance </span>${balance}</p></td>
  <td role="cell" class="jsa_balance bal sr-only"> ${balance} </td></tr>`;
const longDate = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "2-digit" });

const csvTime = (when) => {
  const [, month, day, year, hour, minute, half] = /^(\w+) (\d+), (\d+) (\d+):(\d+)([AP])M$/.exec(when);
  const date = new Date(`${month} ${day}, ${year} ${hour}:${minute} ${half}M UTC`);
  return date.toISOString().slice(0, 19).replace("T", " ");
};
const csvOf = (rows) =>
  ["Date,Description,Amount,Balance", ...rows.map(([when, what, ...amounts]) => [csvTime(when), /[",]/.test(what) ? `"${what.replaceAll('"', '""')}"` : what, ...amounts].join(","))].join("\n");

/** A statement page, with its CSV. `rows` are [when, description, amount, balance], newest first. */
export const statement = ({ name = "Flex MP", start, end, opening = "0.00", closing, rows }) => ({ csv: csvOf(rows), ...page(`<h2>Account Activity</h2><span><strong>${longDate(start)}</strong> thru <strong>${longDate(end)}</strong></span>
    <div class="jsa_summary"><h3>Account Summary</h3><ul><li><span>Account Holder:</span> Example Student</li>
    <li><span>Account Name:</span> ${name}</li><li><span>Account Number:</span> XXXX0000</li>
    <li><span>Current Balance:</span> ${closing}</li></ul>
    <table role="table"><caption class="sr-only">Transaction Overview</caption><tbody>
    <tr role="row"><th role="rowheader">Your beginning balance this period was:</th><td role="cell" class="jsa_amount">${opening}</td></tr>
    <tr role="row"><th role="rowheader">Your ending balance is:</th><td role="cell" class="jsa_total amount">${closing}</td></tr></tbody></table></div>
    <h2>Transactions</h2><table class="jsa_transactions" role="table"><caption class="sr-only"><h2>Transactions</h2></caption><tbody>
    <tr role="row" class="jsa_table-headers"><th scope="col">Date/Time</th><th scope="col">Description</th><th scope="col">Amount</th><th scope="col">Balance</th></tr>
    ${rows.map((row) => statementRow(...row)).join("")}</tbody></table>`) });

export const flexRows = [
  ["Mar 2, 2030 07:47AM", "Example Cafe 02", "-4.95", "383.05"],
  ["Mar 1, 2030 12:05PM", "Example Grill", "-12.00", "388.00"],
  ["Feb 26, 2030 06:48PM", "Deposit", "400.00", "400.00"],
];

const signedOutPlan = page('<h1>My Meal Plan</h1><a href="login.php?cid=338&amp;">Log in</a>');

// Waits until the site has the balances, and then opens them.
const waitingPage = page(`<script>
  function pollTaskmaster() {
    const request = new XMLHttpRequest();
    request.open("GET", "login-check.php?cid=338&skey=x", true);
    request.onload = () => {
      const status = request.responseXML.getElementsByTagName("message")[0].childNodes[0].nodeValue;
      if (status == 1) window.location.href='index.php?skey=x&cid=338&';
      else if (status == -1) window.location.href='login.php?cid=338&';
      else setTimeout("pollTaskmaster()", 50);
    };
    request.send(null);
  }
  setTimeout("pollTaskmaster()", 50);
</script>`);

const section = (cls, row, number, classNumber, days, times, room) => `
  <tr id="STDNT_ENRL_SSVW$${cls}_row_${row}"><td>Section ${number} - Class Nbr ${classNumber}</td>
  <td><span id="DERIVED_SSR_FL_SSR_ST_END_DT1$${row}">01/14/2030 - 05/10/2030</span></td>
  <td><span id="DERIVED_SSR_FL_SSR_DAYS1$${row}">Days: ${days}</span>
      <span id="DERIVED_SSR_FL_SSR_DAYSTIMES1$${row}">Times: ${times}</span></td>
  <td><span id="DERIVED_SSR_FL_SSR_DRV_ROOM1$${row}">${room}</span></td></tr>`;

const course = (cls, label, units, sections) => `
  <a id="DERIVED_SSR_FL_SSR_SCRTAB_DTLS$${cls}">${label}</a>
  <table><tr id="STDNT_ENRL_SSV1$${cls}_row_0"><td>Enrolled</td><td>${units}</td><td>Graded</td><td></td></tr></table>
  <table>${sections}</table>`;

const shell = (user, body) => page(`<div id="pt_sp_ss" user="${user}"></div>${body}`);

const classList =
  `<span id="TERM_VAL_TBL_DESCR">2030 Spring</span>
   <div class="GBSA_class-change-dz"><button data-class-nbr="1002"></button>
     <div class="GBSA_class-change-heading">Class removed</div><p>EXAM 1000 was removed.</p></div>` +
    course(0, "EXAM 1000   INTRO TO EXAMPLES", "3.00",
      section(0, 0, "401", "1001", "None", "None", "Internet") +
      section(0, 1, "205", "1002", "Monday Wednesday", "2:00PM to 3:20PM", "HALL   101")) +
    course(1, "EXAM 2000   EXAMPLE LAB", "1.00",
      section(1, 2, "501", "1003", "Friday", "9:00AM to 11:50AM", "LAB 2"));

// The first address only forwards to a second page, which then loads the class list from a third.
const MYUNT_PAGES = "/EMPLOYEE/SA/c/SSR_STUDENT_FL.";
const MYUNT_HOME = `${MYUNT}/psc/ps/EMPLOYEE/SA/c/NUI_FRAMEWORK.PT_LANDINGPAGE.GBL`;
const classFrame = (list) => shell("student", `<form id="SSR_MD_SP_FL" name="win3" method="post"
    action="${MYUNT}/psc/ps_3${MYUNT_PAGES}SSR_COMPONENT_FL.GBL?Page=SSR_VW_CLASS_FL&amp;pslnkid=X&amp;ICAJAX=1&amp;ICMDTarget=start"></form>
  <div id="target"></div><script>
    setTimeout(() => document.getElementById("target").append(document.createRange().createContextualFragment(${JSON.stringify(list).replaceAll("</", "<\\/")})), 50);
  </script>`);

// The real names of the fields, which a saved login relies on.
const form = (user, password, button) => `<form method="post"><input name="${user}" id="userid"><input name="${password}" type="password">${button}</form>`;
const ssoForm = form("j_username", "j_password", '<button name="_eventId_proceed">Sign in</button>');
const myuntForm = form("userid", "pwd", '<input type="submit" value="Sign in">');

// Microsoft asks for the email first. The password box is already there, but see-through. The ids
// are the real ones, which a saved login relies on.
const microsoftPage = (error = "") => `<form method="post">${error && `<div id="passwordError">${error}</div>`}
  <input name="loginfmt" id="i0116">
  <input name="passwd" id="i0118" type="password" class="moveOffScreen" aria-hidden="true" tabindex="-1" style="opacity:0">
  <button id="idSIButton9">Next</button></form>
  <script>
    const box = document.querySelector("#i0118");
    const email = document.querySelector("#i0116");
    let typed = "";
    email.addEventListener("input", () => (typed = email.value));
    const askPassword = () => {
      box.removeAttribute("aria-hidden");
      box.classList.remove("moveOffScreen");
      box.style.opacity = 1;
      email.style.display = "none";
      document.querySelector("button").textContent = "Sign in";
    };
    if (${Boolean(error)}) askPassword();
    document.forms[0].addEventListener("submit", (event) => {
      if (!box.hasAttribute("aria-hidden")) return;
      event.preventDefault();
      if (typed) setTimeout(askPassword, 200);
    });
  </script>`;
const microsoftForm = microsoftPage();
const stayPage = '<form method="post"><div id="KmsiDescription">Stay signed in?</div><input type="hidden" name="stay" value="1"><button id="idSIButton9">Yes</button></form>';
const verifyPage = '<form method="post"><div id="idDiv_SAOTCAS_Title">Approve sign in request</div><input type="hidden" name="stay" value="1"><button>Approve</button></form>';
const accountsPage = (email) => `<div id="tilesHolder"><div data-test-id="${email}" onclick="location.search = '?email'">${email}</div><div id="otherTile" data-test-id="otherTile" onclick="location.search = '?email'">Other</div></div>`;

// Without a browser, the script that draws Microsoft's pages doesn't run, so only its data counts.
const microsoftData = (pgid, more) =>
  page(`<script>//<![CDATA[
$Config=${JSON.stringify({ pgid, sFT: "flow", sCtx: "context", canary: "canary", sessionId: "id", urlPost: "/example/login", ...more })};
//]]></script>`);
const samlForm = (action) => page(`<form method="POST" name="hiddenform" action="${action}"><input type="hidden" name="SAMLResponse" value="x" /><input type="hidden" name="RelayState" value="y" /></form>`);

export const json = (body, { status = 200, next } = {}) => ({
  status,
  contentType: "application/json",
  headers: next ? { link: `<${CANVAS}${next}>; rel="next"` } : {},
  body: `while(1);${JSON.stringify(body)}`,
});
const refused = json({ status: "unauthorized", errors: [{ message: "user not authorized" }] }, { status: 401 });

const term = { name: "Spring 2030", start_at: "2030-01-14T00:00:00Z", end_at: "2030-05-10T00:00:00Z" };
const api = {
  "/api/v1/users/self": json({ id: 1, name: "Example Student" }),
  "/api/v1/courses": json([{ id: 10, name: "Examples", term }, { id: 11 }], { next: "/api/v1/courses?page=2" }),
  "/api/v1/courses?page=2": json([{ id: 12 }]),
  "/api/v1/courses/11": json({ id: 11, name: "Past Examples", term: { name: "Fall 2029" } }),
  "/api/v1/courses/12": refused,
};

// The sign-in service first shows a loading page that submits itself.
const loading = page(`Loading Session Information
  <form method="post" action="${SSO}?execution=e1s1"><input type="hidden" name="shib_idp_ls_supported"><input type="hidden" name="_eventId_proceed"></form>
  <script>document.forms[0].submit()</script>`);

// It then hands the result to the meal plan site with a form that submits itself.
const assertion = page(`
  <form method="post" action="${PLAN}/Shibboleth.sso/SAML2/POST">
    <input type="hidden" name="RelayState" value="https&#x3a;&#x2f;&#x2f;mealplans.unt.edu&#x2f;login.php">
    <input type="hidden" name="SAMLResponse" value="x"></form>
  <script>document.forms[0].submit()</script>`);

/**
 * Serves the fake sites. Sign-in state lives in cookies, as on the real sites.
 * Tests can change `site` at any time:
 *   loop       the meal plan site and Canvas forget every sign-in
 *   expired    every session has ended until the next sign-in
 *   down       host that answers 503
 *   offline    host that can't be reached
 *   slow       milliseconds before each page answers, or a function that gives them for a host and path
 *   slowLogin  milliseconds Canvas's login service takes to move on, once
 *   microsoft  "verify", "stay" or "accounts" for that extra step at Microsoft
 *   remembered  Microsoft doesn't want the password again
 *   microsoftPost  where Microsoft's page sends the login without a browser
 *   journey    what Canvas's login service calls its login
 *   classesLeadHome  whether the class page leads back to the page after a login
 *   home       HTML of the page a myUNT login leads to
 *   mealPlan   HTML to show in place of the balances
 *   schedule   HTML to show in place of the class list
 *   statement  function that returns a meal plan statement page for { start, end }
 *   preparing  how many times the meal plan site says that it isn't ready after a sign-in, or -1 if it failed
 *   statementMenu  page that lists the meal plan accounts
 *   canvas     Canvas API responses by path, or functions that return them for a URL, whatever its page
 */
export function fakeUnt(site = {}) {
  const visited = [];
  const direct = [];
  const logins = [];
  let justSignedIn = false;

  // Canvas's login as it looks to plain requests, with the steps that scripts take in a browser.
  const canvasWithoutBrowser = (url, { submitted, sent, body, password }) => {
    if (url.href === `${CANVAS}/login/oauth2/callback?code=c%2B1&state=s`) {
      if (site.loop) return redirect(`${CANVAS}/login`);
      const target = encodeURIComponent(`${CANVAS}/?login_success=1`);
      return { ...redirect(`${CANVAS_BROKER}/delegated_auth_pass_through?target=${target}`), headers: { "set-cookie": "canvas=1; Path=/; Secure" } };
    }
    if (url.href === `${CANVAS}/login`) return redirect(`${CANVAS}/login/saml`);
    if (url.href === `${CANVAS}/login/saml`) return submitted ? samlForm(`${IDENTITY}/am/AuthConsumer`) : redirect(AUTHORIZE);
    if (url.origin === IDENTITY) {
      const journey = site.journey ?? "inst-meta-login-v2_20";
      if (url.href === AUTHORIZE) return redirect(`${IDENTITY}/?goto=${encodeURIComponent(AUTHORIZE)}&realm=/alpha`);
      if (url.pathname === "/am/AuthConsumer") return redirect(`${IDENTITY}/?goto=${encodeURIComponent(AUTHORIZE)}&realm=/alpha&responsekey=key`);
      if (url.pathname === "/am/oauth2/authorize") return redirect(`${CANVAS_BROKER}/login/oauth2/callback?code=c%2B1&state=s&iss=x`);
      if (url.pathname === "/") return page('<script type="module" src="./assets/index.js"></script>');
      if (url.pathname === "/assets/index.js") return { contentType: "text/javascript", body: `const name="${journey}";` };
      if (url.searchParams.get("authIndexValue") !== journey) return { contentType: "text/plain", status: 400, body: "Unauthorized authIndexValue" };
      if (url.searchParams.get("responsekey") === "key") {
        const known = JSON.parse(body).authId === "step";
        return { contentType: "application/json", body: JSON.stringify(known ? { tokenId: "x", successUrl: `${IDENTITY}/am/oauth2/authorize` } : {}) };
      }
      const output = [{ name: "redirectUrl", value: CANVAS_SSO }, { name: "redirectMethod", value: "GET" }];
      return { contentType: "application/json", body: JSON.stringify({ authId: "step", callbacks: [{ type: "RedirectCallback", output }] }) };
    }
    if (url.origin !== new URL(MICROSOFT).origin) return null;
    const done = samlForm(`${CANVAS}:443/login/saml`);
    if (url.pathname === "/kmsi") return sent.get("LoginOptions") === "1" && sent.get("flowToken") === "flow" ? done : page("Error");
    if (site.remembered) return done;
    if (!submitted) return microsoftData("ConvergedSignIn", { sErrorCode: "50058", ...(site.microsoftPost && { urlPost: site.microsoftPost }) });
    if (password === "wrong") return microsoftData("ConvergedSignIn", { sErrorCode: "50126" });
    if (sent.get("ctx") !== "context" || sent.get("canary") !== "canary") return page("Error");
    if (site.microsoft === "verify") return microsoftData("ConvergedTFA");
    return site.microsoft === "stay" ? microsoftData("KmsiInterrupt", { urlPost: "/kmsi" }) : done;
  };

  const delay = async (host, path) => {
    const wait = typeof site.slow === "function" ? site.slow(host, path) : site.slow;
    if (wait) await sleep(wait);
  };

  const respond = (request) => {
    const url = new URL(request.url());
    const signedIn = (name) => !site.expired && (request.headers().cookie ?? "").includes(name);
    const submitted = request.method() === "POST";
    const sent = new URLSearchParams(request.postData() ?? "");
    const password = sent.get("password") ?? sent.get("j_password") ?? sent.get("pwd") ?? sent.get("passwd");
    if (submitted && password !== null) logins.push({ host: url.host, password, ...(sent.has("loginfmt") && { email: sent.get("loginfmt") }) });
    if (request.headers()["x-site"]) {
      const body = request.postData() ?? "";
      const response = canvasWithoutBrowser(url, { submitted, sent, body, password });
      if (response) {
        if (submitted && password !== null && password !== "wrong") site.expired = false;
        return response;
      }
    }
    if (submitted && password === "wrong") {
      const form = { [MYUNT]: myuntForm, [new URL(SSO).origin]: ssoForm }[url.origin];
      return page(form ? `Wrong password. ${form}` : microsoftPage("Wrong password."));
    }
    if (submitted) site.expired = false;
    if (site.down === url.host) return { ...page("Unavailable"), status: 503 };
    if (site.offline === url.host) return null;
    const withCookie = (response, name) => ({
      ...response,
      headers: { "set-cookie": `${name}=1; Path=/; Secure` },
    });
    visited.push(url.host + url.pathname);

    if (url.origin === PLAN) {
      if (url.pathname === "/index.php") {
        if (!signedIn("plan") || !url.searchParams.get("skey")) return signedOutPlan;
        return site.mealPlan === undefined ? { ...balances, body: balances.body + planLinks } : page(site.mealPlan);
      }
      if (url.pathname.startsWith("/statement")) {
        if (!signedIn("plan") || !url.searchParams.get("skey")) return signedOutPlan;
        if (url.pathname === "/statementnew.php") return site.statementMenu ?? statementMenu;
        const period = { start: url.searchParams.get("startdate"), end: url.searchParams.get("enddate") };
        const asked = (answer) =>
          url.searchParams.get("format") === "csv" && answer.csv !== undefined ? { contentType: "text/csv;charset=UTF-8", body: answer.csv } : answer;
        if (site.statement) return asked(site.statement(period));
        if (url.searchParams.get("acct") === "7") {
          return asked(statement({ ...period, name: "Meal Swipes", opening: "10", closing: "9", rows: [["Mar 1, 2030 08:00AM", "Example Hall", "-1", "9"]] }));
        }
        return asked(statement({ ...period, closing: "383.05", rows: flexRows }));
      }
      if (url.pathname === "/login-check.php") {
        const status = site.preparing > 0 ? 0 : site.preparing === -1 ? -1 : 1;
        if (status === 0) site.preparing -= 1;
        return { contentType: "text/xml", body: `<response><message>${status}</message></response>` };
      }
      if (url.pathname === "/Shibboleth.sso/SAML2/POST") {
        justSignedIn = !site.loop;
        const back = redirect(`${PLAN}/login.php?cid=338`);
        return site.loop ? back : withCookie(back, "plan");
      }
      // The site asks for the password at every visit to this page, even when signed in.
      const accepted = justSignedIn;
      justSignedIn = false;
      if (url.searchParams.has("fullscreen")) return waitingPage;
      return accepted ? page("<script>window.location.href='/login.php?skey=x&cid=338&fullscreen=1&wason=';</script>") : redirect(`${SSO}?SAMLRequest=x`);
    }
    if (url.href.startsWith(SSO)) {
      const step = url.searchParams.get("execution");
      if (step === "e1s3") return assertion;
      if (step === "e1s2") {
        if (submitted && site.duo) return redirect(DUO);
        return submitted ? assertion : page(site.ssoForm ?? ssoForm);
      }
      return step === "e1s1" && submitted ? redirect(`${SSO}?execution=e1s2`) : loading;
    }
    if (url.href.startsWith(DUO)) {
      return url.search ? redirect(`${SSO}?execution=e1s3`) : page('<a href="?approved">Approve</a>');
    }
    if (url.origin === MYUNT) {
      if (url.searchParams.get("cmd") === "login") {
        return submitted ? withCookie(redirect(MYUNT_HOME), "myunt") : page(myuntForm);
      }
      if (!signedIn("myunt")) return shell("GUEST", "Class search");
      if (url.href === MYUNT_HOME) return site.home === undefined ? shell("student", "Home") : page(site.home);
      const list = site.schedule ?? classList;
      if (url.pathname.endsWith("SSR_START_PAGE_FL.GBL")) return site.classesLeadHome ? redirect(MYUNT_HOME) : redirect(`${MYUNT}/psc/ps_newwin${MYUNT_PAGES}SSR_MD_SP_FL.GBL?Action=U`);
      if (url.pathname.endsWith("SSR_MD_SP_FL.GBL")) return classFrame(list);
      const part = `<?xml version="1.0"?><PAGE id="start"><GENSCRIPT id="script"><![CDATA[if (1 < 2) start();]]></GENSCRIPT><FIELD id="win3"><![CDATA[${list}]]></FIELD></PAGE>`;
      return url.searchParams.has("ICAJAX") ? { contentType: "text/xml", body: part } : shell("student", list);
    }
    // Canvas's login goes through two other hosts and then back through Canvas.
    if (url.href === CANVAS_LOGIN) {
      const wait = site.slowLogin ?? 0;
      site.slowLogin = 0;
      return page(`<script>setTimeout(() => location.replace("${CANVAS_SSO}"), ${wait})</script>`);
    }
    if (url.href === CANVAS_SSO) return redirect(`${CANVAS}/SAML2/Login`);
    if (url.href.startsWith(MICROSOFT)) {
      if (submitted && password !== null && site.microsoft === "verify") return page(verifyPage);
      if (submitted && password !== null && site.microsoft === "stay") return page(stayPage);
      if (submitted) return redirect(`${CANVAS}/login/callback`);
      if (site.microsoft === "accounts" && !url.search) return page(accountsPage(site.account));
      return page(site.microsoftForm ?? microsoftForm);
    }
    if (url.origin === CANVAS) {
      if (url.pathname === "/login") return redirect(CANVAS_LOGIN);
      if (url.pathname === "/SAML2/Login") return redirect(MICROSOFT);
      if (url.pathname === "/login/callback") {
        return site.loop ? redirect(`${CANVAS}/login`) : withCookie(redirect(`${CANVAS}/`), "canvas");
      }
      if (url.pathname === "/") return page("Dashboard");
      if (!signedIn("canvas")) return json({ status: "unauthenticated" }, { status: 401 });
      const pageNumber = url.searchParams.get("page");
      const path = url.pathname + (pageNumber ? `?page=${pageNumber}` : "");
      const any = site.canvas?.[url.pathname];
      const response = site.canvas?.[path] ?? (typeof any === "function" ? any : null) ?? api[path] ?? json({ errors: [] }, { status: 404 });
      return typeof response === "function" ? response(url) : response;
    }
    return null;
  };

  // Requests made without a browser go over real HTTP to this computer, so their cost is real too.
  const server = createServer(async (incoming, answer) => {
    let body = "";
    for await (const part of incoming) body += part;
    await delay(incoming.headers["x-site"], incoming.url);
    const response = respond({
      url: () => `https://${incoming.headers["x-site"]}${incoming.url}`,
      method: () => incoming.method,
      headers: () => incoming.headers,
      postData: () => body,
    });
    if (!response) return incoming.socket.destroy();
    direct.push(incoming.url);
    // The browser can't be given a real redirect here, so its pages use a script. The real sites answer with one.
    const to = /^<!doctype html><body><script>location\.replace\(("[^"]+")\)<\/script>/.exec(response.body)?.[1];
    if (to) Object.assign(response, { status: 302, headers: { ...response.headers, location: JSON.parse(to) } });
    answer.writeHead(response.status ?? 200, { "content-type": response.contentType, ...response.headers });
    answer.end(response.body);
  });

  const connect = async (storageState) => {
    if (!server.listening) await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    server.unref();
    const home = `http://127.0.0.1:${server.address().port}`;
    const cookies = storageState.cookies.map((cookie) => ({ ...cookie, domain: "127.0.0.1", secure: false }));
    const http = await request.newContext({ storageState: { cookies, origins: [] } });
    const gained = new Map();
    const send = (method) => async (address, options) => {
      const url = new URL(address);
      const cookie = [...gained.values()].map(({ name, value }) => `${name}=${value}`).join("; ");
      const response = await http[method](home + url.pathname + url.search, {
        ...options,
        headers: { ...options.headers, "x-site": url.host, ...(cookie && { cookie }) },
      });
      // These are for HTTPS only, so the client leaves them out here.
      const [name, value] = response.headers()["set-cookie"]?.split(";")[0].split("=") ?? [];
      if (name) gained.set(name, { name, value, domain: url.host, path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" });
      return response;
    };
    return {
      get: send("get"),
      post: send("post"),
      storageState: async () => ({ ...storageState, cookies: [...storageState.cookies, ...gained.values()] }),
      dispose: () => http.dispose(),
    };
  };

  return {
    site,
    visited,
    // Addresses read without a browser.
    direct,
    // Every login that was sent.
    logins,
    connect,
    prepare: (context) =>
      context.route("**/*", async (route) => {
        const { host, pathname, search } = new URL(route.request().url());
        await delay(host, pathname + search);
        const response = respond(route.request());
        await (response ? route.fulfill(response) : route.abort("connectionrefused"));
      }),
  };
}

// Pauses as a person would, so the server sees the login page before it is sent.
export async function signInByHand(page, password = "secret", { pause = 1500 } = {}) {
  const user = page.locator("#userid, #i0116");
  await user.waitFor({ state: "attached" });
  // After a wrong password, Microsoft only asks for the password.
  if (await user.isVisible()) await user.fill("student");
  await page.waitForTimeout(pause);
  const next = page.getByRole("button", { name: "Next" });
  if (await next.isVisible()) await next.click();
  await page.locator('input[type="password"]:not([aria-hidden])').fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
