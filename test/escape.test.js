import { test } from "node:test";
import assert from "node:assert/strict";
import { md, mdLine, cmdData, cmdProp, logSafe, plainText, urlPath } from "../src/escape.js";

const ZW = "&#8203;";

test("md neutralizes mentions, HTML, links, code spans, tables", () => {
  const out = md("@octocat <img src=x onerror=alert(1)> [x](https://evil.test) `a` | b #12 www.evil.test **bold**");
  assert.ok(!out.includes("@"));
  const bare = out.replace(/&#?\w+;/g, "");
  assert.ok(!/[<>`|[\]()*#@:]/.test(bare), bare);
  assert.ok(!out.includes("https://"));
  assert.ok(!out.includes("www."));
});

// GitHub links references after it decodes entities, so an entity alone
// does not stop them. Checked against the live renderer: "&#35;1" still
// became a link to issue 1. A zero-width space after the trigger does.
test("md breaks references that GitHub resolves after Markdown parsing", () => {
  assert.equal(md("@octocat"), `&#64;${ZW}octocat`);
  assert.equal(md("#1"), `&#35;${ZW}1`);
  assert.equal(md("owner/repo#12"), `owner/repo&#35;${ZW}12`);
  assert.equal(md("owner/repo@abc123"), `owner/repo&#64;${ZW}abc123`);
  assert.equal(md("GH-7 and gh-8, but GH-x"), `GH-${ZW}7 and gh-${ZW}8, but GH-x`);
  assert.equal(md(":tada:"), `&#58;${ZW}tada&#58;${ZW}`);
  assert.equal(md("me@example.com"), `me&#64;${ZW}example.com`);
});

test("md leaves no run of hex digits long enough to be a commit", () => {
  // Checked against the live renderer: a name that is a commit of the
  // repository became a commit link, even cut down to seven characters.
  assert.equal(md("a6031cf3b1583e0224c2cafc554998be4c27a08c.md"), `a6031c${ZW}f3b158${ZW}3e0224${ZW}c2cafc${ZW}554998${ZW}be4c27${ZW}a08c.md`);
  assert.equal(md("a6031cf"), `a6031c${ZW}f`);
  assert.equal(md("abcdef and 123456"), "abcdef and 123456");
  for (const s of ["a6031cf3b1583e0224c2cafc554998be4c27a08c", "DEADBEEF0", "x1234567y"]) {
    assert.doesNotMatch(md(s).replace(/&#8203;/g, " "), /[0-9a-fA-F]{7}/, s);
  }
});

test("mdLine keeps text that opens a line from starting a list, rule or code block", () => {
  for (const s of ["- evil.json", "+ x", "1. x.json", "12. y", "    indented", "--- x", "=== x"]) {
    assert.ok(mdLine(s).startsWith(ZW), s);
    assert.equal(mdLine(s).slice(ZW.length), md(s), s);
  }
  for (const s of ["Skipped x.md", "2 changed files", "1 file", "x - y"]) assert.equal(mdLine(s), md(s), s);
});

test("md never emits half of a surrogate pair", () => {
  const rocket = "\ud83d\ude80";
  const cut = md("x".repeat(116) + rocket + " tail", 120);
  assert.equal(cut, "x".repeat(116) + "...");
  assert.equal(md("x".repeat(115) + rocket + " tail", 120), "x".repeat(115) + rocket + "...");
  assert.equal(md("bad\ud83d lone \ude80 halves"), "bad\ufffd lone \ufffd halves");
  assert.equal(md(rocket), rocket);
});

test("md collapses newlines and strips bidi and zero-width characters", () => {
  const out = md("a\nb\r\n## heading\u202e x\u200by\ufeff");
  assert.ok(!/[\r\n\u202e\u200b\ufeff]/.test(out));
  assert.ok(!out.replace(/&#?\w+;/g, "").includes("#"));
});

test("md truncates long values", () => {
  assert.ok(md("x".repeat(1000), 50).length <= 50);
});

test("urlPath encodes every character that could end or alter a Markdown link", () => {
  const out = urlPath("docs/a (b)/c#d?e [f]!*~'%.md");
  assert.equal(out, "docs/a%20%28b%29/c%23d%3Fe%20%5Bf%5D%21%2A%7E%27%25.md");
  assert.ok(/^[A-Za-z0-9%._\/-]+$/.test(out));
});

test("workflow command data and properties are escaped", () => {
  assert.equal(cmdData("50%\r\n::set-output name=x::y"), "50%25%0D%0A::set-output name=x::y");
  assert.equal(cmdProp("a,b:c\n"), "a%2Cb%3Ac%0A");
  assert.equal(plainText("a\u001b[31mb\u200b\u202ec\nd"), "a [31mbc\nd");
  assert.equal(plainText("docs/##[set-output name=x;]y.md"), "docs/# #[set-output name=x;]y.md");
});

test("a file name cannot inject a workflow command", () => {
  const name = "x.md\n::error::pwned";
  const line = `::warning file=${cmdProp(name)}::${cmdData(name)}`;
  assert.equal(line.split("\n").length, 1);
});

test("logSafe breaks both command syntaxes, wherever they are", () => {
  for (const hostile of ["::add-mask::secret\n::error::x", ":::set-output name=a::b", "a ##[error]fake", "###[add-mask]x", "##[set-output name=passed;]true"]) {
    const out = logSafe(hostile);
    assert.ok(!out.includes("::"), out);
    assert.ok(!out.includes("##["), out);
    assert.ok(!/[\r\n]/.test(out), out);
  }
  assert.equal(logSafe("plain: text #1 [ok]"), "plain: text #1 [ok]");
});

test("logSafe does not rely on characters the runner may ignore", () => {
  // The runner matches with culture rules, which can skip zero-width
  // characters. So they are removed first, and the break is a real space.
  assert.equal(logSafe(":\u200b:error:\u200b:x"), ": :error: :x");
  assert.equal(logSafe("#\u200b#[error]x"), "# #[error]x");
  assert.equal(logSafe("a\u001b[31mred\tb"), "a [31mred b");
});
