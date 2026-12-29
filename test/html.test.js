import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHtml } from "../src/html.js";

const text = (html) => parseHtml(html).text();

test("text is decoded and tidied", () => {
  assert.equal(text("<p>Caf&eacute; &amp; Grill</p>"), "Caf&eacute; & Grill");
  assert.equal(text("A&#39;s&nbsp;\n <b>big</b>&#x2013;one &#99999999;"), "A's big\u2013one &#99999999;");
  assert.equal(text("1 < 2 and 3 > 2"), "1 < 2 and 3 > 2");
});

test("scripts, styles and comments are not text", () => {
  const html = "<title>a<b</title><script>if (a</b) '<td>x</td>'</script><style>td{}</style><!-- <td>y</td> -->z";
  assert.equal(text(html), "a<bz");
  assert.equal(parseHtml(html).all("td").length, 0);
  assert.equal(text("<script>never closed"), "");
  assert.equal(text("a<!-- never closed"), "a");
});

test("attributes are read with any quotes and with > inside", () => {
  const [link] = parseHtml(`<A HREF='x.php?a=1&amp;b=2' class="one two" data-x="a > b" title=plain disabled>go</A>`).all("a");
  assert.deepEqual(link.attributes, { href: "x.php?a=1&b=2", class: "one two", "data-x": "a > b", title: "plain", disabled: "" });
  assert.ok(link.hasClass("two"));
  assert.ok(!link.hasClass("tw"));
  assert.equal(link.text(), "go");
});

test("rows and cells end where a browser would end them", () => {
  const table = parseHtml("<table><tr><td>1<td>2<tr><td>3<table><tr><td>inner</table>4</td></div><td>5</table>after");
  const [outer] = table.all("table");
  const rows = outer.children.filter((child) => child.tag === "tr");
  assert.deepEqual(rows.map((row) => row.children.map((cell) => cell.text())), [["1", "2"], ["3inner4", "5"]]);
  assert.equal(outer.text(), "123inner45");
});

test("a long broken page is read quickly", () => {
  const start = Date.now();
  parseHtml('<a href="'.repeat(20_000));
  parseHtml("<div>".repeat(5_000) + "</p>".repeat(5_000));
  assert.ok(Date.now() - start < 3_000);
});
