# Contributing

Bug reports and pull requests are welcome. Please leave names, IDs, grades, balances and passwords out of both, also in screenshots.

## Setup

You need [Node.js](https://nodejs.org) 20 or later, and Chrome, Edge or Chromium.

```sh
git clone https://github.com/GauthamRNair/unt-student-mcp.git
cd unt-student-mcp
npm install
npm test
```

## Tests

`npm test` uses made-up pages and never contacts UNT.

`npm run test:live` signs in to the real sites with your account and reports only counts. To check one site, run `node test/live.js canvas`, `due`, `changes`, `myunt`, `mealplan` or `history`. `node test/lifetime.js` measures how long each site keeps you signed in, which takes most of a night. If a site check fails, it prints the pages the sign-in went through, without cookie values or the private parts of addresses.

## Speed

`npm run bench` times the server on made-up pages and writes a report with timelines and a flame graph to `dist/bench`. A pull request with the label `speed` gets the same test, with before and after images posted as a comment.

## Releases

Pushing a tag such as `v0.1.0`, matching the version in `package.json` and `manifest.json`, builds the Claude Desktop extension and publishes a release.
