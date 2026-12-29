const isPrivate = (part) => part.length > 24 || /\d{4}/.test(part) || /[%@=]/.test(part);
const mask = (text, separator) =>
  text.split(separator).map((part) => (isPrivate(part) ? "<id>" : part)).join(separator);

/**
 * Records the pages a browser goes through: host, path, status and the names of
 * the cookies set. Leaves out queries, cookie values and anything like an id.
 */
export function recordPages(context, lines) {
  context.on("page", (page) => {
    page.on("response", async (response) => {
      const request = response.request();
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
      const { host, pathname } = new URL(response.url());
      const index = lines.push("") - 1;
      const line = `${request.method()} ${mask(host, ".")}${mask(pathname, "/")} ${response.status()}`;
      lines[index] = line;
      const headers = await response.headersArray().catch(() => []);
      const cookies = headers
        .filter(({ name }) => name.toLowerCase() === "set-cookie")
        .flatMap(({ value }) => value.split("\n"))
        .map((value) => mask(value.split("=")[0].trim(), "_"));
      if (cookies.length) lines[index] = `${line} sets ${[...new Set(cookies)].join(", ")}`;
    });
  });
}
