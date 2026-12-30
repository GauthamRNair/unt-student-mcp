const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title"]);
// Tags whose end may be left out, and what an opening tag closes within the same table or list.
const CELL = ["td", "th"];
const ROW = [...CELL, "tr"];
const CLOSES = {
  td: CELL,
  th: CELL,
  tr: ROW,
  thead: [...ROW, "thead", "tbody"],
  tbody: [...ROW, "thead", "tbody"],
  tfoot: [...ROW, "thead", "tbody"],
  li: ["li"],
  option: ["option"],
};
const BOUNDARY = new Set(["table", "ul", "ol", "select"]);
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<[!?][^>]*>|<(\/?)([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">]){0,4000})>|[^<]+|</gi;
const ATTRIBUTE = /([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", ndash: "\u2013", mdash: "\u2014", rsquo: "\u2019", lsquo: "\u2018" };

const decode = (text) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, decimal, hex, name) => {
    if (name) return ENTITIES[name] ?? all;
    const code = decimal ? Number(decimal) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** An element of a parsed page. Strings among its children are text. */
class Element {
  constructor(tag, source = "") {
    this.tag = tag;
    this.children = [];
    this.source = source;
  }

  get attributes() {
    return (this.parsed ??= Object.fromEntries(
      [...this.source.matchAll(ATTRIBUTE)].map(([, name, a, b, c]) => [name.toLowerCase(), decode(a ?? b ?? c ?? "")])
    ));
  }

  get id() {
    return this.attributes.id ?? "";
  }

  hasClass(name) {
    return (this.attributes.class ?? "").split(/\s+/).includes(name);
  }

  /** Every element below this one that passes, in page order. */
  all(test) {
    const matches = typeof test === "string" ? (element) => element.tag === test : test;
    const found = [];
    const look = (element) => {
      for (const child of element.children) {
        if (typeof child === "string") continue;
        if (matches(child)) found.push(child);
        look(child);
      }
    };
    look(this);
    return found;
  }

  first(test) {
    return this.all(test)[0] ?? null;
  }

  /** The text as `textContent` gives it, with whitespace tidied. Leaves out elements that pass `skip`. */
  text(skip = () => false) {
    const join = (element) =>
      element.children.map((child) => (typeof child === "string" ? child : skip(child) ? "" : join(child))).join("");
    return join(this).replace(/\s+/g, " ").trim();
  }
}

/**
 * Reads the HTML of a page without a browser. It covers what the UNT pages use, not all of
 * HTML: missing end tags in tables and lists are understood, and stray end tags are ignored.
 */
export function parseHtml(html) {
  const root = new Element("root");
  const open = [root];
  const tokens = new RegExp(TOKEN);
  for (let token; (token = tokens.exec(html)); ) {
    const [all, end, name, attributes] = token;
    if (!name) {
      if (!/^<[!?]/.test(all)) open.at(-1).children.push(decode(all));
      continue;
    }
    const tag = name.toLowerCase();
    if (end) {
      for (let i = open.length - 1; i > 0; i--) {
        if (open[i].tag === tag) {
          open.length = i;
          break;
        }
        // An end tag inside a table can't close something around it.
        if (open[i].tag === "table") break;
      }
      continue;
    }
    if (CLOSES[tag]) {
      for (let i = open.length - 1; i > 0 && !BOUNDARY.has(open[i].tag); i--) {
        if (CLOSES[tag].includes(open[i].tag)) open.length = i;
      }
    }
    const element = new Element(tag, attributes);
    open.at(-1).children.push(element);
    if (VOID.has(tag)) continue;
    if (!RAW.has(tag)) {
      open.push(element);
      continue;
    }
    const close = new RegExp(`</${tag}`, "gi");
    close.lastIndex = tokens.lastIndex;
    const stop = close.exec(html)?.index ?? html.length;
    // Browsers count script text as text too, but no reader wants it.
    if (tag === "textarea" || tag === "title") element.children.push(decode(html.slice(tokens.lastIndex, stop)));
    tokens.lastIndex = stop;
  }
  return root;
}
