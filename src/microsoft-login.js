const ORIGIN = "https://login.microsoftonline.com";

// Runs in the page. Says what the page asks for, or null if it is something else or still loading.
// With `act`, it does that one thing first. Checking and filling in happen in one step, so the page
// can't change to another site halfway.
function inPage({ origin, act, login }) {
  if (location.origin !== origin) return null;
  const find = (selector) =>
    [...document.querySelectorAll(selector)].find(
      // The password box is in the page before its turn, but out of sight.
      (e) => e.checkVisibility() && e.getAttribute("aria-hidden") !== "true" && !e.classList.contains("moveOffScreen")
    );
  const email = find("#i0116");
  const password = find("#i0118");
  const next = find("#idSIButton9");
  const accounts = find("#tilesHolder") && [...document.querySelectorAll("#tilesHolder [data-test-id]")];
  const other = find("#idA_PWD_SwitchToPassword");
  // Approving a request, typing a code or choosing how to verify.
  const verify = find("#idDiv_SAOTCAS_Title, #idRichContext_DisplaySign, #idTxtBx_SAOTCC_OTC, #idDiv_SAOTCS_Proofs, #idSubmit_ProofUp_Redirect");
  const what =
    (find("#usernameError, #passwordError") && "error") ||
    (find("#KmsiCheckboxField, #KmsiDescription") && next && "stay") ||
    (verify && "verify") ||
    (password && next && "password") ||
    (email && next && "email") ||
    (accounts && "account") ||
    (other && "other way") ||
    null;
  if (!act) return what;
  if (act !== what) return null;

  const fill = (box, value) => {
    if (new URL(box.form?.action || location.href, location.href).origin !== origin) return null;
    box.value = value;
    // The page keeps its own copy of what was typed.
    for (const name of ["input", "change"]) box.dispatchEvent(new Event(name, { bubbles: true }));
    next.click();
    return act;
  };
  if (act === "email") return fill(email, login.user);
  if (act === "password") return fill(password, login.password);
  if (act === "account") {
    const own = accounts.find((e) => e.dataset.testId.toLowerCase() === login.user.toLowerCase()) ?? document.querySelector("#otherTile");
    own?.click();
  } else (act === "stay" ? next : other).click();
  return act;
}

/**
 * Fills in Microsoft's sign-in page with a saved login. The email and the password come on separate
 * steps, and each is sent once at most. Anything else, such as a verification, is left to the student.
 */
export class MicrosoftLogin {
  #login;
  #done = new Set();

  constructor(login) {
    this.#login = login;
  }

  /** Resolves to "rejected", "verify", a step that can be taken, or null if there is nothing to do. */
  async look(page) {
    if (new URL(page.url()).origin !== ORIGIN) return null;
    const what = await page.evaluate(inPage, { origin: ORIGIN });
    const sent = this.#done.has("email") || this.#done.has("password");
    if (what === "error") return sent ? "rejected" : null;
    if (what === "verify") return what;
    // Without an error, asking again can also mean that the page is still busy with the last answer.
    if (!what || this.#done.has(what) || (what === "stay" && !this.#done.has("password"))) return null;
    return what;
  }

  /** Takes a step that `look` found. */
  async take(page, step) {
    // Even if the answer below never arrives, the step may have been taken.
    this.#done.add(step);
    try {
      return Boolean(await page.evaluate(inPage, { origin: ORIGIN, act: step, login: this.#login }));
    } catch {
      // The page was replaced. The error isn't passed on, in case it quotes the login.
      return true;
    }
  }
}
