import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { analyzeText, analyzeJson, applyRepetition, calibrate, stripInlineMarkdown, splitSentences, parseMarkdown, CHECKS } from "../src/engine.js";
import { buildLexicon } from "../src/patterns.js";

const fixture = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const checks = (...on) => new Set(on);
const byCheck = (r, c) => r.deductions.filter((d) => d.check === c);

test("sloppy fixture scores low, clean fixture scores high", () => {
  const sloppy = analyzeText(fixture("sloppy.markdown"));
  const clean = analyzeText(fixture("clean.markdown"));
  assert.ok(sloppy.score < 50, `sloppy scored ${sloppy.score}`);
  assert.equal(sloppy.grade, "sloppy");
  assert.ok(clean.score >= 85, `clean scored ${clean.score}`);
  assert.equal(clean.grade, "human");
});

test("fenced code, tables, inline code, URLs and images are not prose", () => {
  const raw = [
    "Short line here.",
    "",
    "```js",
    "// furthermore moreover robust \u2014",
    "```",
    "",
    "~~~",
    "delve tapestry",
    "~~~",
    "",
    "| robust | holistic |",
    "|---|---|",
    "",
    "![robust diagram](https://example.com/robust.png)",
    "",
    "See `leverage()` and https://example.com/robust-utilize for more.",
    "",
    "<!-- furthermore this is a comment -->",
  ].join("\n");
  const r = analyzeText(raw);
  assert.equal(r.findings.filter((f) => f.check === "lexical").length, 0);
  assert.equal(r.findings.filter((f) => f.check === "typography").length, 0);
});

test("stripInlineMarkdown keeps link text and drops markup", () => {
  assert.equal(stripInlineMarkdown("A [link](http://x.y) and **bold** and `code`"), "A link and bold and CODE");
});

test("splitSentences protects abbreviations and decimals", () => {
  assert.deepEqual(splitSentences("Use e.g. this. Version 2.5 works. Done!"), ["Use e.g. this.", "Version 2.5 works.", "Done!"]);
});

test("front matter is ignored", () => {
  const r = analyzeText("---\ntitle: A robust and comprehensive title\n---\nHello there.\n");
  assert.equal(r.findings.length, 0);
});

test("typography: em dash, en dash, curly quotes", () => {
  const r = analyzeText("One \u2014 two.\nThree \u2013 four.\n\u201Cquoted\u201D and \u2018single\u2019.\n", { checks: checks("typography") });
  assert.equal(r.findings.length, 3);
  assert.equal(byCheck(r, "typography")[0].pts, 15);
  const off = analyzeText("One \u2014 two.\n", { checks: checks("lexical") });
  assert.equal(off.score, 100);
});

test("listicle: bold-lead bullets over density", () => {
  const raw = ["Intro sentence here.", "", "- **One:** a", "- **Two:** b", "- **Three:** c", "- **Four:** d"].join("\n");
  const r = analyzeText(raw, { checks: checks("listicle") });
  assert.ok(byCheck(r, "listicle").length === 1);
  const two = analyzeText("- **One:** a\n- **Two:** b\n", { checks: checks("listicle") });
  assert.equal(two.score, 100);
});

test("lexical: built-in, extra-phrases literal, allow-phrases", () => {
  const raw = "We utilize a robust plan. The a+b (x) thing is here.";
  assert.equal(analyzeText(raw, { checks: checks("lexical") }).findings.length, 2);
  const lex = buildLexicon({ extra: ["a+b (x)"], allow: ["robust"] });
  const r = analyzeText(raw, { checks: checks("lexical"), lexicon: lex });
  assert.deepEqual(r.findings.map((f) => f.phrase).sort(), ["a+b (x)", "utilize"]);
});

test("extra-phrases are literal, so regex syntax cannot cause ReDoS", () => {
  const evil = "(a+)+$";
  const lex = buildLexicon({ extra: [evil, ".*"] });
  const text = "a".repeat(5000) + "!";
  const start = Date.now();
  const r = analyzeText(text, { checks: checks("lexical"), lexicon: lex });
  assert.ok(Date.now() - start < 1000);
  assert.equal(r.findings.length, 0);
  assert.equal(analyzeText("this has .* in it", { checks: checks("lexical"), lexicon: lex }).findings.length, 1);
});

test("built-in regexes finish fast on adversarial lines", () => {
  const lines = [
    "is not " + "a,".repeat(3000),
    "**" + "x".repeat(5000),
    "*Part 1 of 2" + "*".repeat(5000),
    "Here are " + "x ".repeat(5000),
    "- **" + "*".repeat(5000),
    "a" + "'-a".repeat(5000),
    "[" + "](".repeat(5000),
  ];
  const start = Date.now();
  analyzeText(lines.join("\n\n"));
  assert.ok(Date.now() - start < 2000, `took ${Date.now() - start}ms`);
});

test("structural: series deck, announcer, corporate heading, imperative closing", () => {
  const raw = [
    "*Part 2 of 5: the sequel*",
    "",
    "Here are the three things to know.",
    "",
    "## Conclusion",
    "",
    "Use small files, keep tests close to code, review every change twice, and never deploy on a Friday without a rollback plan ready.",
  ].join("\n");
  const r = analyzeText(raw, { checks: checks("structural") });
  const kinds = r.findings.map((f) => f.message.slice(0, 12));
  assert.equal(r.findings.length, 4, JSON.stringify(kinds));
});

test("negation: more than the limit is penalized", () => {
  const line = (i) => `This is not about speed ${i}, it is about trust.`;
  const raw = [1, 2, 3, 4].map(line).join("\n\n");
  const r = analyzeText(raw, { checks: checks("negation") });
  assert.equal(byCheck(r, "negation").length, 1);
  assert.equal(analyzeText([1, 2].map(line).join("\n\n"), { checks: checks("negation") }).score, 100);
});

test("rhythm: flat medium sentences are penalized, short docs are exempt", () => {
  const s = "The service reads each record from the queue and writes it to the warehouse table.";
  const flat = Array(12).fill(s).join(" ");
  const r = analyzeText(flat, { checks: checks("rhythm") });
  const reasons = byCheck(r, "rhythm").map((d) => d.reason).join(" | ");
  assert.match(reasons, /variation/);
  assert.match(reasons, /short sentences/);
  assert.match(reasons, /run/);
  assert.equal(analyzeText(Array(3).fill(s).join(" "), { checks: checks("rhythm") }).score, 100);
});

test("bold, punctuation, cadence thresholds", () => {
  const bold = Array(20).fill("Some **bold** word here and **more** text.").join(" ");
  assert.equal(byCheck(analyzeText(bold, { checks: checks("bold") }), "bold").length, 1);
  const colons = Array(20).fill("Note: this. Also: that (with an aside).").join(" ");
  assert.equal(byCheck(analyzeText(colons, { checks: checks("punctuation") }), "punctuation").length, 2);
  const paras = Array(12).fill("First sentence here. Second sentence here.").join("\n\n");
  assert.equal(byCheck(analyzeText(paras, { checks: checks("cadence") }), "cadence").length, 1);
});

test("thresholds change outcomes", () => {
  const bold = Array(20).fill("Some **bold** word here and **more** text.").join(" ");
  const r = analyzeText(bold, { checks: checks("bold"), thresholds: { "max-bold-per-1k": 1000 } });
  assert.equal(r.score, 100);
});

test("repetition: same heading across files deducts and flags", () => {
  const a = analyzeText("## Why this matters\n\nText.\n", { file: "a.md" });
  const b = analyzeText("## Why this matters\n\nText.\n", { file: "b.md" });
  const dups = applyRepetition([a, b], new Set(CHECKS));
  assert.equal(dups.length, 1);
  assert.equal(a.score, 98);
  assert.equal(b.findings[0].check, "repetition");
  const c = analyzeText("## Why this matters\n", { file: "c.md" });
  const d = analyzeText("## Why this matters\n", { file: "d.md" });
  assert.equal(applyRepetition([c, d], new Set(["lexical"])).length, 0);
});

test("JSON metadata: typography and filler in any string", () => {
  const raw = JSON.stringify({ posts: [{ title: "A robust plan", excerpt: "Fast \u2014 cheap" }] }, null, 2);
  const r = analyzeJson(raw, { file: "meta.json" });
  assert.equal(r.kind, "meta");
  assert.equal(r.findings.length, 2);
  assert.ok(r.findings.every((f) => f.line > 1));
  assert.equal(r.score, 100 - 5 - 2);
  assert.match(analyzeJson("{not json", {}).error, /Invalid JSON/);
});

test("calibrate derives thresholds from reference writing", () => {
  const cal = calibrate([fixture("clean.markdown")]);
  assert.equal(cal.files, 1);
  for (const k of ["min-cv", "min-short-pct", "max-mean-length", "max-bold-per-1k"]) {
    assert.equal(typeof cal.thresholds[k], "number", k);
  }
  assert.ok(cal.thresholds["min-cv"] < 0.64);
  assert.deepEqual(calibrate([]).thresholds, {});
});

test("task list bullets and blockquotes are parsed as prose", () => {
  const p = parseMarkdown("- [x] **Done:** thing\n> quoted line\n", []);
  assert.equal(p.boldLeadBullets.length, 1);
  assert.equal(p.paragraphs[0].text, "quoted line");
});
