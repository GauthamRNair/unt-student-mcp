# unt-student-mcp

An MCP server that lets your AI assistant look up your University of North Texas coursework, class schedule and meal plan balance.

> "What's due this week, and what am I missing in Calculus?"
>
> "How much Flex do I have left, and what have I spent it on this week?"
>
> "What's my first class on Tuesday, and where is it?"

This is an unofficial student project. It is not affiliated with or endorsed by UNT or Instructure.

> [!IMPORTANT]
> Instructure's [API policy](https://www.instructure.com/policies/canvas-api-policy) prohibits connecting to Canvas through MCP servers it has not approved, and it has not approved this one. Using the Canvas tools could cost you access to Canvas. You can [turn them off](#turning-off-canvas) and keep the rest.

## Install

You need Google Chrome or Microsoft Edge. On Linux, Chromium also works.

### Claude Desktop

Download `unt-student-mcp.mcpb` from the [latest release](https://github.com/GauthamRNair/unt-student-mcp/releases/latest) and double-click it. Nothing else is required.

### Other apps

These need [Node.js](https://nodejs.org) 20 or later and [Git](https://git-scm.com). While this repository is private, Git also has to be signed in to a GitHub account that can see it.

First, install the server and confirm that it finds a supported browser:

```sh
npm install --global git+https://github.com/GauthamRNair/unt-student-mcp.git
unt-student-mcp --check
```

Then add it to your app.

**Claude Code**

```sh
claude mcp add --scope user unt-student -- unt-student-mcp
```

**Codex**

```sh
codex mcp add unt-student -- unt-student-mcp
```

**Cursor, Windsurf and most other clients** use this JSON in their MCP settings:

```json
{
  "mcpServers": {
    "unt-student": {
      "command": "unt-student-mcp"
    }
  }
}
```

VS Code uses the same entry, but under `"servers"` instead of `"mcpServers"`. If a client on Windows can't start it, set `command` to `cmd` and add `"args": ["/c", "unt-student-mcp"]`.

To update later, run the `npm install` command again.

## Signing in

There are two ways to sign in, and asking a question never opens a window by itself:

- **By hand:** if a sign-in is needed, your AI app asks whether you want to sign in now. If you say yes, a browser window opens on UNT's own sign-in page. Sign in there as usual and the window closes by itself.
- **With a saved login (Windows):** the server signs in for you, and nothing shows on your screen. See [Saving your login](#saving-your-login).

Canvas, myUNT and the meal plan site have separate sign-ins. Each is needed again after you quit the app or when UNT ends the session.

On Windows, Canvas can stay signed in after you quit. Turn on **Stay signed in to Canvas** in the extension's settings, or set `UNT_KEEP_CANVAS_SIGN_IN` to `true`. The session is then saved in `.unt-student-mcp` in your home folder, encrypted for your Windows account. It doesn't include your password, Canvas still decides when the session ends, and `sign_out` deletes the file. The meal plan site and myUNT end their sessions on purpose after a short time, so those aren't saved.

### Saving your login

myUNT and the meal plan site end every session after a short time. On Windows, you can save your UNT login so that the server signs in to those two for you. This takes one command, which comes with the `npm install` command [above](#other-apps). The Claude Desktop extension uses the same saved login:

```
unt-student-mcp --save-login
```

Windows asks for your EUID and password in its own window and keeps them in Credential Manager on this computer. They are only sent to `sso.unt.edu` and `my.unt.edu`. This works without a browser, and if a page isn't as expected, the server uses a hidden one. If UNT wants a Duo approval, the request comes to your phone, and the answer says so. If the server can't get past a page, it tells you, and you can sign in by hand.

UNT can lock an account after several failed sign-ins. If UNT doesn't accept the saved login, the server tries it once and never again until you save a new one. Other programs that run under your Windows account can read Credential Manager too, so don't use this on a shared account. `unt-student-mcp --forget-login` deletes every saved login.

Canvas signs in at Microsoft instead, so it has a saved login of its own, with your UNT email address:

```
unt-student-mcp --save-canvas-login
```

It follows the same rules, and is only filled in on `login.microsoftonline.com`. The server uses it once Canvas has ended the session, so together with **Stay signed in to Canvas** that is rare. If Microsoft asks whether to stay signed in, the server answers yes, which lasts until the app quits.

On macOS and Linux you always sign in yourself.

## Tools

| Tool | What it returns |
| --- | --- |
| `get_meal_plan` | Balances and the last few transactions from mealplans.unt.edu |
| `get_meal_plan_history` | Every meal plan transaction in a period, with the balance after each. The last 6 months by default |
| `get_class_schedule` | Registered classes from myUNT: sections, days, times, rooms and units |
| `list_courses` | Canvas courses with current and final scores, for one term or all of them |
| `get_assignments` | Assignments in one course: due dates, scores, status and grading category |
| `get_assignment_groups` | Grading categories, weights and drop rules for one course |
| `get_todo` | Your Canvas to-do list |
| `get_announcements` | Recent announcements in the courses you name |
| `get_whats_due` | Unfinished work due soon in every course this term, with your corrections |
| `get_changes` | New grades, assignments, moved due dates and announcements since you last asked |
| `correct_whats_due` | Your saved corrections for one course. Canvas itself doesn't change |
| `canvas_get` | Any other read-only path in the [Canvas REST API](https://developerdocs.instructure.com/services/canvas) |
| `sign_in` | Nothing. Opens a window to sign in by hand, if you agree |
| `sign_out` | Nothing. Forgets the current session |

Asking the same thing again within 5 minutes uses the last answer, and says when it was read. If that answer is over a minute old, the server also reads the site again in the background for next time. Ask for the latest, and your assistant can set `fresh` to read the site right away.

The server only reads from UNT and Canvas. It can't submit work, send messages, change your classes or spend money. The schedule covers the term myUNT opens by default and leaves out waitlisted classes. Canvas times are converted to US Central, except in `canvas_get`, which returns them in UTC as Canvas does.

### When Canvas is wrong

Many classes have work that Canvas doesn't list, or list work that doesn't count. Tell your assistant, or give it the syllabus, and it can save corrections: ignore an assignment, change its date, add work that isn't on Canvas, or keep a note such as "only labs count". `get_whats_due` uses them from then on and says which items came from you.

### Turning off Canvas

In Claude Desktop, open the extension's settings and turn off **Canvas tools**. In other apps, set the environment variable `UNT_CANVAS` to `false`:

```json
"env": { "UNT_CANVAS": "false" }
```

## Privacy

- You type your password into UNT's page. The server doesn't read it or save it, unless you choose to [save your login](#saving-your-login).
- Session cookies and recent answers are kept in memory and are gone when the app quits, unless you turn on **Stay signed in to Canvas**. The server saves two small files in `.unt-student-mcp` in your home folder: your corrections, once you make one, and the time and due dates from the last time you asked what changed. Neither holds grades or cookies. Set `UNT_DATA_DIR` to keep them somewhere else, or delete them to start over.
- Your grades, schedule and transactions go to the AI app you connect, and to whichever company runs its model.

UNT's [acceptable use policy](https://policy.unt.edu/policy/14-003) applies to anything you do with your account, including through this server.

## Troubleshooting

**A site asks you to sign in again right after you did.** If you use a VPN, turn it off and try once more. The meal plan site has done this on a VPN.

**No supported browser is found.** Set the environment variable `UNT_BROWSER` to the full path of Chrome, Edge or Chromium.

**The browser doesn't respond.** If Chrome starts but hangs, the server switches to Edge. If neither responds, restart the computer.

**The server runs on a computer without a screen.** That isn't supported yet, because signing in by hand needs a window.

**myUNT doesn't load.** It is often down for maintenance in the evening and at weekends. Try again later.

**A tool says the page may have changed.** UNT has probably redesigned it. Please [open an issue](https://github.com/GauthamRNair/unt-student-mcp/issues), and leave out your name, ID, grades and balances.

## Development

```sh
git clone https://github.com/GauthamRNair/unt-student-mcp.git
cd unt-student-mcp
npm install
npm test
```

`npm test` uses made-up pages and never contacts UNT. `npm run test:live` signs in to the real sites with your account and reports only counts. To check one site, run `node test/live.js canvas`, `due`, `changes`, `myunt`, `mealplan` or `history`. `node test/lifetime.js` measures how long each site keeps you signed in, which takes most of a night. If a site check fails, it prints the pages the sign-in went through, without cookie values or the private parts of addresses. `npm run bench` times the server on made-up pages and writes a report with timelines and a flame graph to `dist/bench`. A pull request with the label `speed` gets the same test, with before and after images posted as a comment.

Pushing a tag such as `v0.1.0`, matching the version in `package.json` and `manifest.json`, builds the Claude Desktop extension and publishes a release.

## License

[MIT](LICENSE)
