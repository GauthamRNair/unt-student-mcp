import { powershell } from "./powershell.js";
import { Store } from "./store.js";

const TARGET = "unt-student-mcp";
// After a try whose outcome isn't known, such as when the app quit halfway.
const TRY_AGAIN_MS = 60 * 60_000;
const UNREADABLE = " The saved login couldn't be read.";

const API = `
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class UntVault {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Credential {
    public int Flags, Type;
    public string TargetName, Comment;
    public long LastWritten;
    public int BlobSize;
    public IntPtr Blob;
    public int Persist, AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias, UserName;
  }
  [DllImport("advapi32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredWriteW(ref Credential c, int flags);
  [DllImport("advapi32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string target, int type, int flags, out IntPtr c);
  [DllImport("advapi32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32")] static extern void CredFree(IntPtr c);
  public static void Write(string target, string user, string password) {
    byte[] bytes = Encoding.Unicode.GetBytes(password);
    IntPtr blob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      // Type 1 is a generic credential. Persist 2 keeps it on this computer only.
      Credential c = new Credential { Type = 1, Persist = 2, TargetName = target, UserName = user, Blob = blob, BlobSize = bytes.Length };
      if (!CredWriteW(ref c, 0)) throw new Win32Exception();
    } finally { Marshal.FreeHGlobal(blob); }
  }
  public static string[] Read(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return null;
    try {
      Credential c = (Credential)Marshal.PtrToStructure(p, typeof(Credential));
      return new[] { c.UserName, Marshal.PtrToStringUni(c.Blob, c.BlobSize / 2) };
    } finally { CredFree(p); }
  }
  public static void Delete(string target) { CredDeleteW(target, 1, 0); }
}
'@
`;

// Everything but plain names could be read as part of the script.
const quoted = (target) => {
  if (!/^[\w-]+$/.test(target)) throw new Error("Not a plain name.");
  return `'${target}'`;
};

/** Windows Credential Manager. */
export const windowsVault = (target = TARGET, { email = false } = {}) => {
  const message = `Your UNT ${email ? "email address" : "EUID"} and password. They are saved in Windows Credential Manager on this computer.`;
  return {
    /** Windows's own dialog takes the password, so it isn't typed into this program. Resolves to whether it was saved. */
    ask: async () =>
      (await powershell(
        `${API}
$login = Get-Credential -Message '${message}'
if ($login) {
  $plain = $login.GetNetworkCredential()
  $user = ${email ? "$login.UserName" : "$plain.UserName"}
  if ($user ${email ? "-like '*?@?*'" : ""} -and $plain.Password) { [UntVault]::Write(${quoted(target)}, $user, $plain.Password); 'saved' }
}`,
        { dialog: true, timeout: 10 * 60_000 }
      )) === "saved",
    read: async () => {
      const output = await powershell(`${API}
$login = [UntVault]::Read(${quoted(target)})
if ($login) { $login | ForEach-Object { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_)) } }`);
      const [user, password] = output.split(/\s+/).map((text) => Buffer.from(text, "base64").toString("utf8"));
      return user && password ? { user, password } : null;
    },
    /** For tests. */
    write: (user, password) =>
      powershell(
        `${API}
$login = [Console]::In.ReadToEnd() -split " " | ForEach-Object { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($_)) }
[UntVault]::Write(${quoted(target)}, $login[0], $login[1])`,
        { input: [user, password].map((text) => Buffer.from(text, "utf8").toString("base64")).join(" ") }
      ),
    remove: () => powershell(`${API}\n[UntVault]::Delete(${quoted(target)})`),
  };
};

/**
 * The student's UNT login, if they saved one. UNT locks an account after repeated failures, so a
 * login that was rejected isn't tried again until it is saved again. The file next to the
 * corrections only says whether there is a login and whether it was rejected.
 */
export class SavedLogin {
  #vault;
  #store;
  #now;
  /** The option that saves this login. */
  flag;
  /** For the student, when there is a saved login that can't be used. */
  note = "";

  constructor({ vault = windowsVault(), store = new Store("saved-login.json"), flag = "--save-login", now = Date.now } = {}) {
    this.#vault = vault;
    this.#store = store;
    this.#now = now;
    this.flag = flag;
  }

  async save() {
    if (!(await this.#vault.ask())) return false;
    await this.#store.update(() => ({ saved: true }));
    return true;
  }

  async forget() {
    await this.#vault.remove();
    await this.#store.update(() => ({ saved: false }));
  }

  /** Whether there is a login that may be used now. Quick, because it doesn't read the login itself. */
  async isUsable() {
    this.note = "";
    try {
      const { saved, rejected, triedAt } = await this.#store.load();
      if (!saved) return false;
      if (rejected) this.#explainRejected();
      else if (triedAt && this.#now() - triedAt < TRY_AGAIN_MS) {
        this.note = " The saved login isn't used for an hour, because the last sign-in with it didn't finish.";
      } else return true;
    } catch {
      this.note = UNREADABLE;
    }
    return false;
  }

  /** Resolves to { user, password }, or null when the student has to sign in by hand. */
  async load() {
    if (!(await this.isUsable())) return null;
    const login = await this.#vault.read().catch(() => null);
    if (!login) this.note = UNREADABLE;
    return login;
  }

  /** Has to be called before the login is sent, so that a crash can't lead to a second try. */
  trying = () => this.#store.update((state) => ({ ...state, triedAt: this.#now() }));
  accepted = () => this.#store.update(({ saved }) => ({ saved }));
  rejected = () => {
    this.#explainRejected();
    return this.#store.update((state) => ({ ...state, rejected: true }));
  };

  #explainRejected() {
    this.note =
      " UNT didn't accept the saved login, so it won't be tried again. " +
      `To save a new one, the user can run the server with ${this.flag} in a terminal. Never ask for the password in the chat.`;
  }
}

/** Canvas signs in at Microsoft, which wants the email address instead of the EUID. */
export const savedCanvasLogin = () =>
  new SavedLogin({
    vault: windowsVault(`${TARGET}-canvas`, { email: true }),
    store: new Store("saved-canvas-login.json"),
    flag: "--save-canvas-login",
  });

/**
 * Whether a new login page is showing after submitLogin. The page may be on its way to the next
 * one, so both signs have to come from the same page.
 */
export const isAskedAgain = (page) =>
  page.evaluate(() => {
    const boxes = [...document.querySelectorAll('input[type="password"]')];
    return !document.documentElement.dataset.sent && boxes.some((box) => box.checkVisibility());
  });

/**
 * Fills in the login page and sends it, once. Resolves to false if this isn't the page that was
 * expected. Everything happens in one step inside the page, so it can't change to another site
 * halfway.
 */
export async function submitLogin(page, { origin, user, password, button }, login) {
  try {
    return await page.evaluate(
      ({ origin, names, login, button }) => {
        const box = document.querySelector(`input[type="password"][name="${names.password}"]`);
        const user = box?.form?.elements[names.user];
        const send = box?.form?.querySelector(button);
        if (location.origin !== origin || !user || !send || new URL(box.form.action).origin !== origin) return false;
        user.value = login.user;
        box.value = login.password;
        // A new page without this mark means that the login was asked for again.
        document.documentElement.dataset.sent = "true";
        send.click();
        return true;
      },
      { origin, names: { user, password }, login, button }
    );
  } catch {
    // The page can be replaced before the answer arrives. The error isn't passed on, in case it quotes the login.
    return true;
  }
}
