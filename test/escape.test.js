import { test } from "node:test";
import assert from "node:assert/strict";
import { md, cmdData, cmdProp, logSafe } from "../src/escape.js";

test("md neutralizes mentions, HTML, links, code spans, tables", () => {
  const out = md("@octocat <img src=x onerror=alert(1)> [x](https://evil.test) `a` | b #12 www.evil.test **bold**");
  assert.ok(!out.includes("@"));
  const bare = out.replace(/&#?\w+;/g, "");
  assert.ok(!/[<>`|[\]()*#@]/.test(bare), bare);
  assert.ok(!out.includes("https://"));
  assert.ok(!out.includes("www."));
});

test("md collapses newlines and strips bidi controls", () => {
  const out = md("a\nb\r\n## heading\u202e");
  assert.ok(!/[\r\n\u202e]/.test(out));
  assert.ok(!out.replace(/&#?\w+;/g, "").includes("#"));
});

test("md truncates long values", () => {
  assert.ok(md("x".repeat(1000), 50).length <= 50);
});

test("workflow command data and properties are escaped", () => {
  assert.equal(cmdData("50%\r\n::set-output name=x::y"), "50%25%0D%0A::set-output name=x::y");
  assert.equal(cmdProp("a,b:c\n"), "a%2Cb%3Ac%0A");
});

test("a file name cannot inject a workflow command", () => {
  const name = "x.md\n::error::pwned";
  const line = `::warning file=${cmdProp(name)}::${cmdData(name)}`;
  assert.equal(line.split("\n").length, 1);
});

test("logSafe breaks :: and line breaks", () => {
  const out = logSafe("::add-mask::secret\n::error::x");
  assert.ok(!out.includes("::"));
  assert.ok(!out.includes("\n"));
});
