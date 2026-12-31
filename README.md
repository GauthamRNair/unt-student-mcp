# UNT Student MCP

[![Latest release](https://img.shields.io/github/v/release/GauthamRNair/unt-student-mcp?label=release)](https://github.com/GauthamRNair/unt-student-mcp/releases/latest) [![MIT license](https://img.shields.io/github/license/GauthamRNair/unt-student-mcp)](LICENSE)

An [MCP](https://modelcontextprotocol.io) server that lets your AI assistant look up your University of North Texas coursework, class schedule and meal plan balance. It works with Claude, Codex, Cursor and other MCP clients.

> "What's due this week, and what am I missing in Calculus?"
>
> "How much Flex do I have left, and what have I spent it on this week?"
>
> "What's my first class on Tuesday, and where is it?"

It runs on your computer and only reads. It can't submit work, send messages, change your classes or spend money.

This is an unofficial student project. It is not affiliated with or endorsed by UNT or Instructure.

> [!IMPORTANT]
> Instructure's [API policy](https://www.instructure.com/policies/canvas-api-policy) prohibits connecting to Canvas through MCP servers it has not approved, and it has not approved this one. Using the Canvas tools could cost you access to Canvas. You can [turn them off](#turning-off-canvas) and keep the rest.

## Install

You need Google Chrome or Microsoft Edge. On Linux, Chromium also works.

### Claude Desktop

**Windows:** open PowerShell from the Start menu, paste this and press Enter. Claude opens an install window, where you select **Install**.

```powershell
cd $env:TEMP; curl.exe -fLO https://github.com/GauthamRNair/unt-student-mcp/releases/latest/download/unt-student-mcp.mcpb; start claude-desktop unt-student-mcp.mcpb
```

Or [download the extension](https://github.com/GauthamRNair/unt-student-mcp/releases/latest/download/unt-student-mcp.mcpb) and drag it onto the **Extensions** page in Claude's settings. Double-clicking it doesn't work for now, because Claude for Windows doesn't register that type of file.

**Mac:** [download the extension](https://github.com/GauthamRNair/unt-student-mcp/releases/latest/download/unt-student-mcp.mcpb) and double-click it.

### Other apps

These need [Node.js](https://nodejs.org) 20 or later and [Git](https://git-scm.com).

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

### Updates

When a new version is out, your assistant tells you, and how to get it. In Claude Desktop on Windows, say yes and it opens the install window for you. You don't have to remove the old version, and your settings are kept. Nothing updates by itself. To turn this off, use **Update notices** in the extension's settings, or set `UNT_UPDATE_CHECK` to `false`.

## Signing in

If a sign-in is needed, your AI app asks whether you want to sign in now. If you say yes, a browser window opens on UNT's own sign-in page, and closes by itself when you're done. Canvas, myUNT and the meal plan site each have their own sign-in.

You sign in again after you quit the app or when a site ends the session, which myUNT and the meal plan site do after a short time. On Windows, two options make that rarer. Both are off unless you turn them on.

### Staying signed in to Canvas

Turn on **Stay signed in to Canvas** in the extension's settings, or set `UNT_KEEP_CANVAS_SIGN_IN` to `true`. The session, without your password, is then saved in `.unt-student-mcp` in your home folder, encrypted for your Windows account. Canvas still decides when it ends, and `sign_out` deletes the file.

### Saving your login

With a saved login, the server signs in to myUNT and the meal plan site for you, without opening a window. Saving it takes the `npm install` command [above](#other-apps), also if you use the Claude Desktop extension:

```
unt-student-mcp --save-login
```

Windows asks for your EUID and password in its own window and keeps them in Credential Manager. The server only sends them to `sso.unt.edu` and `my.unt.edu`. If UNT wants a Duo approval, the request comes to your phone. If the server can't get past a page, it tells you, and you can sign in by hand.

UNT can lock an account after several failed sign-ins, so a login that was rejected is never tried again until you save a new one. Other programs that run under your Windows account can read Credential Manager too, so don't use this on a shared account.

Canvas signs in at Microsoft, with your UNT email address, so its login is saved separately:

```
unt-student-mcp --save-canvas-login
```

It is only filled in on `login.microsoftonline.com`. `unt-student-mcp --forget-login` deletes both.

## Tools

**Meal plan and classes**

| Tool | What it returns |
| --- | --- |
| `get_meal_plan` | Balances and the last few transactions from mealplans.unt.edu |
| `get_meal_plan_history` | Every meal plan transaction in a period, with the balance after each. The last 6 months by default |
| `get_class_schedule` | Registered classes from myUNT: sections, days, times, rooms and units |

**Canvas**

| Tool | What it returns |
| --- | --- |
| `get_whats_due` | Unfinished work in every course this term: due soon, past due or without a date, with your corrections |
| `get_changes` | New grades, assignments, moved due dates and announcements since you last asked |
| `list_courses` | Courses with current and final scores, for one term or all of them |
| `get_assignments` | Assignments in one course: due dates, scores, status and grading category |
| `get_feedback` | Teacher comments and rubric marks on your work in one course, or on one assignment |
| `get_assignment_groups` | Grading categories, weights and drop rules for one course |
| `get_todo` | Your Canvas to-do list |
| `get_announcements` | Recent announcements in the courses you name |
| `correct_whats_due` | Your saved corrections for one course. Canvas itself doesn't change |
| `canvas_get` | Any other read-only path in the [Canvas REST API](https://developerdocs.instructure.com/services/canvas) |

**Signing in and out**

| Tool | What it does |
| --- | --- |
| `sign_in` | Opens a window to sign in by hand, if you agree |
| `sign_out` | Forgets the current session |
| `update` | Opens the install window for the latest version. Only in Claude Desktop on Windows |

Asking the same thing again within 5 minutes uses the last answer, and says when it was read. If that answer is over a minute old, the server also reads the site again in the background for next time. Ask for the latest, and your assistant can set `fresh` to read the site right away.

The schedule covers the term myUNT opens by default and leaves out waitlisted classes. Canvas times are converted to US Central, except in `canvas_get`, which returns them in UTC as Canvas does.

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
- After you first use it in a session, and then once a day, the server asks GitHub for the number of the latest version. Nothing about you is sent with it. You can [turn this off](#updates).
- Your grades, schedule and transactions go to the AI app you connect, and to whichever company runs its model.

UNT's [acceptable use policy](https://policy.unt.edu/policy/14-003) (14.003) applies to anything you do with your account, including through this server.

## Troubleshooting

**A site asks you to sign in again right after you did.** If you use a VPN, turn it off and try once more. The meal plan site has done this on a VPN.

**No supported browser is found.** Set the environment variable `UNT_BROWSER` to the full path of Chrome, Edge or Chromium.

**The browser doesn't respond.** If Chrome starts but hangs, the server switches to Edge. If neither responds, restart the computer.

**The server runs on a computer without a screen.** That isn't supported yet, because signing in by hand needs a window.

**myUNT doesn't load.** It is often down for maintenance in the evening and at weekends. Try again later.

**A tool says the page may have changed.** UNT has probably redesigned it. Please [open an issue](https://github.com/GauthamRNair/unt-student-mcp/issues), and leave out your name, ID, grades and balances.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
