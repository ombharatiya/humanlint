import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  analyzeText,
  analyzeJson,
  applyRepetition,
  calibrate,
  measure,
  validateThresholds,
  stripInlineMarkdown,
  splitSentences,
  parseMarkdown,
  countWords,
  CHECKS,
  CHECK_CAPS,
  DEFAULT_THRESHOLDS,
  THRESHOLD_SPECS,
  MAX_FINDINGS,
} from "../src/engine.js";
import { buildLexicon, unusedAllowPhrases, LEXICAL_PATTERNS } from "../src/patterns.js";
import { groupFindings, plural } from "../src/format.js";

const fixture = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const checks = (...on) => new Set(on);
const byCheck = (r, c) => r.deductions.filter((d) => d.check === c);
const phrases = (text, opts) => analyzeText(text, { checks: checks("lexical"), ...opts }).findings.map((f) => f.phrase);

test("sloppy fixture scores low, clean fixture scores high", () => {
  const sloppy = analyzeText(fixture("sloppy.markdown"));
  const clean = analyzeText(fixture("clean.markdown"));
  assert.ok(sloppy.score < 50, `sloppy scored ${sloppy.score}`);
  assert.equal(sloppy.grade, "sloppy");
  assert.ok(clean.score >= 85, `clean scored ${clean.score}`);
  assert.equal(clean.grade, "human");
  // The sloppy fixture exists to trip these checks. If one stops firing, a pattern regressed.
  for (const c of ["listicle", "lexical", "structural", "negation", "rhythm"]) assert.ok(byCheck(sloppy, c).length > 0, c);
});

test("no check can cost more than its documented cap", () => {
  const worst = analyzeText(fixture("sloppy.markdown").replace(/,/g, " \u2014"));
  const spent = {};
  for (const d of worst.deductions) spent[d.check] = (spent[d.check] || 0) + d.pts;
  for (const [check, pts] of Object.entries(spent)) assert.ok(pts <= CHECK_CAPS[check] + 0.05, `${check} cost ${pts}`);
  assert.deepEqual(Object.keys(CHECK_CAPS), CHECKS);
});

// ---------------------------------------------------------------- parser

test("fenced code, tables, inline code, URLs, images and comments are not prose", () => {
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
    "| robust | holistic \u2014 |",
    "|---|---|",
    "",
    "![robust diagram](https://example.com/robust.png)",
    "",
    "See `leverage()` and `\u201Cquoted\u201D` and https://example.com/robust-utilize for more.",
    "",
    "<!-- furthermore this is a comment -->",
    "",
    "<!--",
    "robust multi-line comment",
    "-->",
  ].join("\n");
  const r = analyzeText(raw);
  assert.deepEqual(r.findings, []);
  assert.equal(r.score, 100);
});

test("a fence closes only on a bare fence of the same kind", () => {
  const raw = "```\ncode\n```js\nstill code, robust\n```\n\nProse after.";
  assert.deepEqual(analyzeText(raw).findings, []);
  const nested = "````md\n```js\nrobust\n```\n````\n\nReal prose is robust.";
  assert.deepEqual(analyzeText(nested).findings.map((f) => f.line), [7]);
  assert.equal(analyzeText("```js```\n\nRobust text.").findings.length, 1, "a code span that looks like a fence is not a fence");
});

test("indented code, front matter, link definitions and tables without outer pipes are skipped", () => {
  assert.deepEqual(analyzeText("Intro line.\n\n    robust = leverage(seamless)\n\nOutro line.").findings, []);
  assert.deepEqual(analyzeText("---\ntitle: A robust and comprehensive title\n---\nHello there.\n").findings, []);
  assert.deepEqual(analyzeText("+++\ntitle = \"A robust guide\"\n+++\n\nHello there.\n").findings, []);
  assert.deepEqual(analyzeText("See [the docs][d].\n\n[d]: https://example.com/robust \"robust\"\n").findings, []);
  const table = analyzeText("Name | Note\n--- | ---\nrobust | holistic\n\nAfter the table.");
  assert.deepEqual(table.findings, []);
  assert.equal(table.metrics.words, 3);
  // An indented line inside a list is a continuation, not code.
  assert.equal(analyzeText("- item\n\n    More robust text in the item.").findings.length, 1);
});

test("a thematic break at the top is not front matter", () => {
  const r = analyzeText("---\n\nA robust intro paragraph.\n\n---\n\nMore prose.");
  assert.deepEqual(r.findings.map((f) => f.line), [3]);
  assert.equal(r.metrics.words, 6);
  assert.equal(analyzeText("---\n---\nA robust line.").findings.length, 1, "empty front matter is still front matter");
  assert.deepEqual(analyzeText("---\n# comment\ntitle: robust\n...\nPlain.").findings, []);
});

test("old Mac line endings are line endings", () => {
  const raw = "# Title\r\rSome robust prose.\r\r```\rrobust code\r```\r\rLast line.\r";
  const r = analyzeText(raw);
  assert.deepEqual(r.headings, [{ line: 1, text: "Title" }]);
  assert.deepEqual(r.findings.map((f) => [f.line, raw.slice(f.start, f.end)]), [[3, "robust"]]);
  const mixed = "One.\r\nTwo robust.\rThree.\nFour robust.";
  assert.deepEqual(analyzeText(mixed).findings.map((f) => f.line), [2, 4]);
});

test("text inside HTML is prose, tags and attributes are not", () => {
  const raw = '<p align="center">\n  A robust toolkit.\n</p>\n\n<img src="x.png" alt="robust holistic">\n\n<pre>\nrobust\n</pre>\n\n<table><tr><td>robust</td></tr></table>\n';
  const r = analyzeText(raw);
  assert.deepEqual(r.findings.map((f) => `${f.line}:${f.phrase}`), ["2:robust"]);
  assert.equal(r.metrics.words, 3);
});

test("stripInlineMarkdown keeps the words and drops the markup", () => {
  assert.equal(stripInlineMarkdown("A [link](http://x.y) and **bold** and `code`"), "A link and bold and CODE");
  assert.equal(stripInlineMarkdown("![alt text](a.png) [ref][r] note[^1] <kbd>Ctrl</kbd> ~~gone~~"), "ref note Ctrl gone");
  assert.equal(stripInlineMarkdown("See <https://example.com> and https://example.com/a."), "See URL and URL.");
  assert.equal(stripInlineMarkdown("snake_case_name stays, _emphasis_ and __strong__ go"), "snake_case_name stays, emphasis and strong go");
  // A marker with no partner is literal text.
  assert.equal(stripInlineMarkdown("2 * 3 * 4 and .* and a < b and c > d"), "2 * 3 * 4 and .* and a < b and c > d");
  assert.equal(stripInlineMarkdown("\\*not emphasis\\* and \\[not a link\\](x)"), "*not emphasis* and [not a link](x)");
  assert.equal(stripInlineMarkdown("``a ` b`` and `unclosed"), "CODE and `unclosed");
  // Balanced parentheses belong to the link destination.
  assert.equal(stripInlineMarkdown("See [the page](https://en.wikipedia.org/wiki/Foo_(bar)) now."), "See the page now.");
  assert.equal(stripInlineMarkdown("[a](x_(b)_(c)) and [d](e) (aside)"), "a and d (aside)");
  assert.equal(stripInlineMarkdown("[a](never (closed"), "[a](never (closed");
});

test("headings: closing hashes are stripped only after a space", () => {
  const p = parseMarkdown("# One ##\n\n## C#\n\n### Tabs\t###\n\n# #\n\n####\n", []);
  assert.deepEqual(p.headings.map((h) => h.text), ["One", "C#", "Tabs"]);
});

test("list items keep their wrapped lines, and wrapped text is one paragraph", () => {
  const p = parseMarkdown("- This is a long bullet that\n  wraps onto a second line.\n- Second bullet.\n\nA paragraph that\nwraps too.\n", []);
  assert.deepEqual(p.items.map((b) => b.plain), ["This is a long bullet that wraps onto a second line.", "Second bullet."]);
  assert.deepEqual(p.paragraphs.map((b) => b.plain), ["A paragraph that wraps too."]);
});

test("task list bullets and blockquotes are parsed as prose", () => {
  const p = parseMarkdown("- [x] **Done:** thing\n> quoted line\n> [!NOTE]\n", []);
  assert.equal(p.boldLeadBullets.length, 1);
  assert.equal(p.paragraphs[0].text, "quoted line");
  assert.equal(p.paragraphs.length, 1);
});

test("headings: ATX, closing hashes, setext, and what follows a paragraph", () => {
  const p = parseMarkdown("# One #\n\nTwo\n===\n\nThree\n---\n\nText\n\n---\n\nThe year was\n1995. Then it ended.\n", []);
  assert.deepEqual(p.headings.map((h) => [h.level, h.text]), [[1, "One"], [1, "Two"], [2, "Three"]]);
  assert.deepEqual(p.paragraphs.map((b) => b.plain), ["Text", "The year was 1995. Then it ended."]);
});

test("phrases that wrap across lines are found, with exact positions", () => {
  const raw = "We do this in order\nto keep things simple, and it is *important*\nto note that it works.\r\n";
  const r = analyzeText(raw, { checks: checks("lexical") });
  assert.deepEqual(r.findings.map((f) => [f.phrase, f.line, f.column, f.endLine]), [
    ["in order to", 1, 12, 2],
    ["it is important to note", 2, 28, 3],
  ]);
  assert.equal(raw.slice(r.findings[0].start, r.findings[0].end), "in order\nto");
  assert.equal(raw.slice(r.findings[1].start, r.findings[1].end), "it is *important*\nto note");
});

test("positions survive a byte order mark, CRLF, and non-ASCII text", () => {
  const raw = "\uFEFF# Caf\u00e9 notes\r\n\r\nLe caf\u00e9 est robust \ud83d\ude80 ici.\r\n";
  const r = analyzeText(raw, { checks: checks("lexical") });
  assert.equal(r.findings.length, 1);
  assert.equal(raw.slice(r.findings[0].start, r.findings[0].end), "robust");
  assert.equal(r.findings[0].line, 3);
  assert.equal(countWords("na\u00efve caf\u00e9 r\u00e9sum\u00e9"), 3);
});

// ------------------------------------------------------------- sentences

test("splitSentences protects abbreviations and decimals, and splits real endings", () => {
  assert.deepEqual(splitSentences("Use e.g. this. Version 2.5 works. Done!"), ["Use e.g. this.", "Version 2.5 works.", "Done!"]);
  assert.deepEqual(splitSentences("The answer was no. We moved on."), ["The answer was no.", "We moved on."]);
  assert.deepEqual(splitSentences("See No. 5 for details. Next."), ["See No. 5 for details.", "Next."]);
  assert.deepEqual(splitSentences("We shipped v2. Then v3 broke."), ["We shipped v2.", "Then v3 broke."]);
  assert.deepEqual(splitSentences('He said "stop." Then he left. (It was late.) Nobody stayed.'), ['He said "stop."', "Then he left.", "(It was late.)", "Nobody stayed."]);
  assert.deepEqual(splitSentences("It broke at 2 a.m. It was fixed by noon."), ["It broke at 2 a.m.", "It was fixed by noon."]);
  assert.deepEqual(splitSentences("Dr. Lee and the U.S. Navy agreed, etc. Fine."), ["Dr. Lee and the U.S. Navy agreed, etc. Fine."]);
  assert.deepEqual(splitSentences("Wait... Then what? Nothing!"), ["Wait... Then what?", "Nothing!"]);
});

// ---------------------------------------------------------------- checks

test("typography: em dash, en dash, curly quotes, on prose lines and headings only", () => {
  const r = analyzeText("# Title \u2014 one\n\nOne \u2014 two.\nThree \u2013 four.\n\u201Cquoted\u201D and \u2018single\u2019.\n", { checks: checks("typography") });
  assert.deepEqual(r.findings.map((f) => f.line), [1, 3, 4, 5]);
  assert.equal(byCheck(r, "typography")[0].pts, 20);
  assert.match(r.findings[0].message, /^Em dash \(U\+2014\)\.$/);
  assert.match(r.findings[3].message, /^Curly quote \(U\+201C, U\+201D, U\+2018, U\+2019\)\.$/);
  assert.equal(r.findings[3].ranges.length, 4);
  assert.equal(analyzeText("One \u2014 two.\n", { checks: checks("lexical") }).score, 100);
});

test("listicle: bold-lead bullets over density", () => {
  const raw = ["Intro sentence here.", "", "- **One:** a", "- **Two:** b", "- **Three:** c", "- **Four:** d"].join("\n");
  const r = analyzeText(raw, { checks: checks("listicle") });
  assert.equal(byCheck(r, "listicle").length, 1);
  assert.equal(byCheck(r, "listicle")[0].threshold, "listicle-max-per-1k");
  assert.equal(raw.slice(r.findings[0].start, r.findings[0].end), "**One:**");
  assert.equal(analyzeText("- **One:** a\n- **Two:** b\n", { checks: checks("listicle") }).score, 100);
});

test("lexical: built-in, extra-phrases literal, allow-phrases", () => {
  const raw = "We utilize a robust plan. The a+b (x) thing is here.";
  assert.equal(analyzeText(raw, { checks: checks("lexical") }).findings.length, 2);
  const lex = buildLexicon({ extra: ["a+b (x)"], allow: ["robust"] });
  assert.deepEqual(phrases(raw, { lexicon: lex }).sort(), ["a+b (x)", "utilize"]);
  assert.deepEqual(phrases("## A comprehensive guide\n\nPlain text."), ["comprehensive"], "headings are checked too");
});

test("lexical: inflections and curly apostrophes match, terms of art do not", () => {
  assert.deepEqual(phrases("We are delving in, utilising tools, leveraging data and streamlining work."), ["delve", "utilize", "leverage", "streamline"]);
  assert.deepEqual(phrases("It paid big dividends and they pay huge dividends."), ["pays dividends", "pays dividends"]);
  assert.deepEqual(phrases("It played a pivotal role. Let\u2019s dive in. In today\u2019s world. A seamless move."), ["plays a key role", "let's dive in", "in today's", "seamless"]);
  assert.deepEqual(phrases("A robust plan.", { lexicon: buildLexicon({ extra: ["robust plan"] }) }), ["robust plan"], "a phrase inside a longer match is one finding");
  // Your own phrases match your words, not the stand-ins for code and links.
  const own = buildLexicon({ extra: ["code", "url"] });
  assert.deepEqual(phrases("Run `npm test` and open https://example.com now.", { lexicon: own }), []);
  assert.deepEqual(phrases("Read the code, then paste the URL.", { lexicon: own }), ["code", "url"]);
  assert.deepEqual(phrases("Names may contain underscores. Use an underscore, not a dash."), []);
  assert.deepEqual(phrases("This underscores the need, and underscored that point."), ["underscore", "underscore"]);
  assert.deepEqual(phrases("JavaScript has first-class functions and first-class citizens."), []);
  assert.deepEqual(phrases("It has first-class support for plugins."), ["first-class"]);
});

test("allow-phrases accepts the label as documented, any case, with or without punctuation", () => {
  for (const a of ["importantly", "Importantly,", "in practice", "in reality", "the short version", "The Short Version:", "utilizing", "let\u2019s explore"]) {
    assert.equal(buildLexicon({ allow: [a] }).length, LEXICAL_PATTERNS.length - 1, a);
  }
  assert.deepEqual(unusedAllowPhrases({ allow: ["robust", "robus", "synergy"], extra: ["synergy"] }), ["robus"]);
  assert.equal(buildLexicon({ extra: ["synergy", "Synergy"], allow: ["synergy"] }).length, LEXICAL_PATTERNS.length);
});

test("extra-phrases are literal, so regex syntax cannot cause ReDoS", () => {
  const lex = buildLexicon({ extra: ["(a+)+$", ".*"] });
  const start = Date.now();
  const r = analyzeText("a".repeat(5000) + "!", { checks: checks("lexical"), lexicon: lex });
  assert.ok(Date.now() - start < 1000);
  assert.equal(r.findings.length, 0);
  assert.equal(analyzeText("this has .* in it", { checks: checks("lexical"), lexicon: lex }).findings.length, 1);
});

test("structural: announcer anywhere in a paragraph, stock heading, recap closing", () => {
  const raw = [
    "Some context first. Here are the three things to know.",
    "",
    "## Conclusion",
    "",
    "Use small files, keep tests close to code, review every change twice, and never deploy on a Friday without a rollback plan ready.",
  ].join("\n");
  const r = analyzeText(raw, { checks: checks("structural") });
  assert.deepEqual(r.findings.map((f) => f.id), ["enumerated_announcer", "corporate_subheading", "formulaic_imperative_closing"]);
  assert.equal(byCheck(r, "structural")[0].pts, 11.5);
  assert.equal(raw.slice(r.findings[0].start, r.findings[0].end), "Here are the three things to know.");
  // Things people write on purpose are not template patterns.
  assert.equal(analyzeText("*Part 2 of 5: the sequel*\n\nHere is the exact command to run.", { checks: checks("structural") }).score, 100);
});

test('structural: "Summary" counts as a wrap-up only near the end', () => {
  const doc = (tail) => `# Doc\n\n## Summary\n\nAbstract.\n\n## Design\n\nBody.\n\n## Rollout\n\nPlan.\n${tail}`;
  assert.equal(analyzeText(doc(""), { checks: checks("structural") }).findings.length, 0);
  assert.deepEqual(analyzeText(doc("\n## Summary\n\nWrap.\n"), { checks: checks("structural") }).findings.map((f) => f.line), [15]);
});

test("negation: every contrast counts, also across wrapped lines", () => {
  const line = (i) => `This is not about speed ${i}, it is about trust.`;
  const r = analyzeText([1, 2, 3, 4].map(line).join("\n\n"), { checks: checks("negation") });
  assert.equal(byCheck(r, "negation").length, 1);
  assert.equal(analyzeText([1, 2].map(line).join("\n\n"), { checks: checks("negation") }).score, 100);
  const wrapped = "This is not about speed,\nit is about trust. That isn\u2019t a bug,\nit\u2019s a feature. They are not rules,\nthey are habits.";
  assert.equal(analyzeText(wrapped, { checks: checks("negation") }).findings.length, 3);
});

test("rhythm: flat medium sentences are penalized, short docs are exempt", () => {
  const s = "The service reads each record from the queue and writes it to the warehouse table.";
  const r = analyzeText(Array(12).fill(s).join(" "), { checks: checks("rhythm") });
  const reasons = byCheck(r, "rhythm").map((d) => d.reason).join(" | ");
  assert.match(reasons, /barely vary/);
  assert.match(reasons, /short sentences/);
  assert.match(reasons, /run/);
  const short = analyzeText(Array(3).fill(s).join(" "), { checks: checks("rhythm") });
  assert.equal(short.score, 100);
  assert.equal(short.metrics.rhythmApplied, false);
});

test("rhythm: a run is measured in document order", () => {
  const med = "The service reads each record from the queue and writes it to the warehouse table.";
  const four = [med, med, med, med].join(" ");
  const three = [med, med, med].join(" ");
  const t = { thresholds: { "min-sentences-for-rhythm": 2 }, checks: checks("rhythm") };
  // Seven medium sentences, but a list of short items sits between them.
  const broken = analyzeText(`${four}\n\n- Short item.\n- Tiny.\n\n${three}`, t);
  assert.equal(broken.findings.length, 0);
  const raw = `${four}\n\n${three}\n\nShort.`;
  const run = analyzeText(raw, t);
  assert.equal(run.findings.length, 1);
  assert.equal(raw.slice(run.findings[0].start, run.findings[0].end), `${four}\n\n${three}`);
});

test("bold, punctuation, cadence thresholds", () => {
  const bold = Array(20).fill("Some **bold** word here and **more** text.").join(" ");
  assert.equal(byCheck(analyzeText(bold, { checks: checks("bold") }), "bold").length, 1);
  const colons = Array(20).fill("Note: this. Also: that (with an aside).").join(" ");
  assert.equal(byCheck(analyzeText(colons, { checks: checks("punctuation") }), "punctuation").length, 2);
  const paras = Array(12).fill("First sentence here. Second sentence here.").join("\n\n");
  assert.equal(byCheck(analyzeText(paras, { checks: checks("cadence") }), "cadence").length, 1);
  assert.equal(analyzeText("We met at 10:30 and 11:45, at a ratio of 3:1.").metrics.colons, 0);
  // Stars inside code are not bold. Underscore bold is.
  assert.equal(analyzeText("Pass `**kwargs` to it, and `**options` too.").metrics.proseBoldSpans, 0);
  assert.equal(analyzeText("One **bold** and one __strong__ and one *plain* word.").metrics.proseBoldSpans, 2);
});

test("a short note is not punished for one bold word, colon, and aside", () => {
  const r = analyzeText("**Note:** this release is experimental (see the changelog first). It works for a demo.");
  assert.equal(r.score, 100);
  // Density is real once the counts are: the same habits, repeated, still cost.
  const heavy = analyzeText(Array(6).fill("**Note:** this is **very** experimental (see the changelog first).").join(" "));
  assert.ok(byCheck(heavy, "bold").length === 1 && byCheck(heavy, "punctuation").length === 2);
  assert.equal(analyzeText("One robust thing.").deductions[0].pts, 5);
});

test("thresholds change outcomes", () => {
  const bold = Array(20).fill("Some **bold** word here and **more** text.").join(" ");
  assert.equal(analyzeText(bold, { checks: checks("bold"), thresholds: { "max-bold-per-1k": 1000 } }).score, 100);
});

test("thresholds are validated by name, range and type", () => {
  assert.deepEqual(validateThresholds({ "min-cv": "0.4", "monotone-min-run": 5 }), { "min-cv": 0.4, "monotone-min-run": 5 });
  assert.throws(() => validateThresholds({ nope: 1 }), /Unknown threshold "nope"/);
  assert.throws(() => validateThresholds({ "monotone-min-run": 0 }), /whole number from 2 to 1000/);
  assert.throws(() => validateThresholds({ "monotone-min-run": 2.5 }), /whole number/);
  for (const bad of [null, "", " ", true, [], "abc", -1]) assert.throws(() => validateThresholds({ "min-cv": bad }), /min-cv/, String(bad));
  assert.deepEqual(validateThresholds(DEFAULT_THRESHOLDS), DEFAULT_THRESHOLDS);
  assert.deepEqual(Object.keys(DEFAULT_THRESHOLDS), Object.keys(THRESHOLD_SPECS));
  // The engine also survives values that skipped validation.
  assert.equal(analyzeText("One two three. Four five six.", { thresholds: { "monotone-min-run": 0, "min-sentences-for-rhythm": 0 } }).findings.length, 0);
  assert.equal(analyzeText("", { thresholds: { "min-sentences-for-rhythm": 0 } }).score, 100);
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

test("repetition: the section names every README shares are not repetition", () => {
  const doc = "## Installation\n\nText.\n\n## Usage\n\nText.\n\n## Getting Started\n\nText.\n\n## Non-goals\n\nText.\n\n## License\n\nText.\n";
  const a = analyzeText(doc, { file: "packages/a/README.md" });
  const b = analyzeText(doc, { file: "packages/b/README.md" });
  assert.deepEqual(applyRepetition([a, b], new Set(CHECKS)), []);
  assert.equal(a.score, 100);
});

// ------------------------------------------------------------------ JSON

test("JSON metadata: typography and filler in any string, with the right line", () => {
  const raw = JSON.stringify({ posts: [{ title: "A robust plan", excerpt: "Fast \u2014 cheap" }] }, null, 2);
  const r = analyzeJson(raw, { file: "meta.json" });
  assert.equal(r.kind, "meta");
  assert.deepEqual(r.findings.map((f) => [f.check, f.line, f.path]), [["lexical", 4, "posts[0].title"], ["typography", 5, "posts[0].excerpt"]]);
  assert.equal(r.score, 100 - 5 - 2);
  // Escaped characters and long strings still resolve to their line.
  const escaped = '{\n  "a": "plain",\n  "b": "Fast \\u2014 \\"cheap\\" and ' + "x".repeat(200) + '"\n}';
  assert.deepEqual(analyzeJson(escaped, {}).findings.map((f) => f.line), [3]);
});

test("JSON metadata: invalid input is reported without quoting it, deep nesting is safe", () => {
  const bad = analyzeJson('{"a": ##[error]pwned', {});
  assert.equal(bad.error, "Not valid JSON, so it was not checked.");
  assert.equal(bad.score, 100);
  const deep = "[".repeat(20000) + '"robust"' + "]".repeat(20000);
  assert.equal(analyzeJson(deep, {}).findings.length, 1);
});

test("the size of a result is bounded, whatever the input", () => {
  // Fifty thousand levels deep, twenty thousand findings: every path used
  // to be fifty thousand levels long.
  const nested = "[".repeat(50000) + Array.from({ length: 20000 }, (_, i) => `"x \u2014 ${i}"`).join(",") + "]".repeat(50000);
  const j = analyzeJson(nested, {});
  assert.equal(j.findings.length, MAX_FINDINGS);
  assert.equal(j.findingsOmitted, 20000 - MAX_FINDINGS);
  assert.ok(j.findings.every((f) => f.path.length <= 160 && f.message.length < 260));
  assert.ok(JSON.stringify(j).length < 1000000, "under a megabyte, where it used to be gigabytes");
  assert.equal(j.deductions[0].reason, "20000 strings with em dashes, en dashes, or curly quotes", "the count still covers all of them");
  assert.deepEqual(analyzeJson('{"a":{"b":[{"c":"robust"}]}}', {}).findings.map((f) => f.path), ["a.b[0].c"]);

  const many = analyzeText("A robust plan.\n".repeat(5000));
  assert.equal(many.findings.length, MAX_FINDINGS);
  assert.equal(many.findingsOmitted, 5000 - MAX_FINDINGS);
  assert.match(many.deductions[0].reason, /^5000 filler phrases/);
  assert.equal(many.findings[MAX_FINDINGS - 1].line, MAX_FINDINGS, "the first ones in the document are kept");
  assert.equal(analyzeText("A robust plan.").findingsOmitted, undefined);
});

// -------------------------------------------------------------- baseline

test("calibrate derives thresholds from reference writing", () => {
  const clean = fixture("clean.markdown");
  const cal = calibrate([clean, "", "```\ncode only\n```"]);
  assert.equal(cal.files, 1, "documents with no prose are not counted");
  for (const k of ["min-cv", "min-short-pct", "max-mean-length", "max-bold-per-1k"]) {
    assert.equal(typeof cal.thresholds[k], "number", k);
  }
  const m = measure(parseMarkdown(clean, []));
  assert.equal(cal.thresholds["min-cv"], Math.round((m.burstinessCV - 0.05) * 100) / 100);
  assert.deepEqual(validateThresholds(cal.thresholds), cal.thresholds, "derived thresholds are valid thresholds");
  assert.deepEqual(calibrate([]).thresholds, {});
});

// ----------------------------------------------------------------- shape

test("results carry positions, and detail adds sentences", () => {
  const raw = "First robust sentence here. Second one.\n";
  const r = analyzeText(raw, { detail: true });
  const f = r.findings[0];
  assert.deepEqual([f.line, f.column, f.endLine, f.endColumn, f.start, f.end, f.match], [1, 7, 1, 12, 6, 12, "robust"]);
  assert.deepEqual(r.sentences.map((s) => [s.words, raw.slice(s.start, s.end)]), [[4, "First robust sentence here."], [2, "Second one."]]);
  assert.equal(analyzeText(raw).sentences, undefined);
  assert.doesNotThrow(() => JSON.stringify(r));
});

test("groupFindings collapses repeats into readable rows", () => {
  const raw = ["A robust, seamless, robust plan.", "", "- **One:** a", "- **Two:** b", "- **Three:** c", "", "Dash \u2014 here.", "Dash \u2014 again."].join("\n");
  const rows = groupFindings(analyzeText(raw).findings);
  assert.deepEqual(rows.map((r) => [r.lines, r.check, r.count]), [["1", "lexical", 3], ["3-5", "listicle", 3], ["7-8", "typography", 2]]);
  assert.equal(rows[0].text, "3 filler phrases: robust (2), seamless.");
  assert.equal(plural(1, "file"), "1 file");
  assert.equal(plural(2, "entry", "entries"), "2 entries");
});

// ------------------------------------------------------------ robustness

test("random Markdown never throws, and every position it reports is real", () => {
  // A small fixed-seed generator, so a failure can be replayed.
  let seed = 20240607;
  const rand = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  const tokens = [
    "robust", "It is not a bug, it is a feature.", "in order", "to", "Here are the three things.", "word", "A", "no.", "v2.", "e.g.", "2.5", "...",
    "**", "*", "_", "__", "`", "``", "```", "~~~", "~~", "[", "]", "(", ")", "![", "](", "][", "<", ">", "<!--", "-->", "<pre>", "</pre>", "<b>", "\\", "\\*",
    "#", "## ", "- ", "1. ", "7. ", "> ", "|", "---", "===", "+++", "    ", "\t", " ", " ", " ", "\n", "\n", "\n\n", "\r\n", "\u2014", "\u201C", "\u2019", "\ufeff", "\u0000", "\ud83d\ude80", "\u00e9",
    "http://x.y/z", "https://", "www.x.y", ":", "::", "@a", "#1", ".", "!", "?", ",", ";", "'", "\"",
  ];
  const lexicon = buildLexicon({ extra: ["word", "A"] });
  for (let round = 0; round < 400; round++) {
    let text = "";
    const len = 1 + rand(120);
    for (let i = 0; i < len; i++) text += tokens[rand(tokens.length)];
    let r;
    assert.doesNotThrow(() => { r = analyzeText(text, { lexicon, detail: true, thresholds: { "min-sentences-for-rhythm": 2, "monotone-min-run": 2, "listicle-min-items": 1 } }); }, `round ${round}: ${JSON.stringify(text)}`);
    assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100);
    const lineOf = (offset) => text.slice(0, offset).split("\n").length;
    for (const f of r.findings) {
      assert.ok(Number.isInteger(f.line) && f.line >= 1, JSON.stringify(f));
      if (f.start === undefined) continue;
      const where = `round ${round}: ${JSON.stringify(text)} ${JSON.stringify(f)}`;
      assert.ok(f.start >= 0 && f.end > f.start && f.end <= text.length, where);
      assert.equal(f.line, lineOf(f.start), where);
      assert.equal(f.endLine, lineOf(f.end - 1), where);
      assert.ok(f.column >= 1 && f.endColumn >= 1, where);
      for (const [a, b] of f.ranges || []) assert.ok(a >= f.start && b <= f.end && b > a, where);
      if (f.check === "typography") for (const [a] of f.ranges) assert.match(text[a], /[\u2014\u2013\u2018\u2019\u201C\u201D]/, where);
    }
    for (const s of r.sentences) assert.ok(s.start >= 0 && s.end > s.start && s.end <= text.length && s.words >= 1, `round ${round}`);
    assert.equal(r.sentences.length, r.metrics.sentences);
    assert.doesNotThrow(() => groupFindings(r.findings));
    assert.doesNotThrow(() => analyzeJson(text, { lexicon }));
  }
});

// ----------------------------------------------------------- performance

test("hostile input is scored in linear time", () => {
  const MB = 1024 * 1024;
  const para = (unit, lineLen = 4000) => {
    const line = unit.repeat(Math.floor(lineLen / unit.length));
    return Array(Math.ceil(MB / (line.length + 1))).fill(line).join("\n");
  };
  // Each of these took minutes or hours per megabyte before the parser
  // became a single forward scan. They are one paragraph each: the per-line
  // length cap does not protect a paragraph.
  const cases = ["![", "[a", "[a](", "](", "](((", "[a](b(c)", "(aaaa", "<a ", "` `` ``` ", "`a", "**x", "_a_ ", ".", '."""" ', "?!", "is not aaaa, ", "a'-a", "http://x ", "\\*", "~~a", "[(<`*_!", "robust ", "\u2014 \u201Cx\u201D "];
  for (const unit of cases) {
    const start = Date.now();
    analyzeText(para(unit));
    const ms = Date.now() - start;
    assert.ok(ms < 5000, `${JSON.stringify(unit)} took ${ms} ms for 1 MB`);
  }
  // Shapes that are slow per line, repeated over many lines. The heading with
  // a long row of spaces took 7.7 s per megabyte before the scan from the end.
  const spaces = " ".repeat(4990);
  const perLine = [`# a${spaces}b\n`, `> ## a${spaces}#\n`, `# ${"# ".repeat(2400)}\n`, `- **a**${spaces}b\n`, `${spaces}|\n`, `a${spaces}\n`, `*figure${spaces}x\n`].map((line) => line.repeat(Math.ceil(MB / line.length)));
  for (const doc of ["a\n".repeat(MB / 2), "\n".repeat(MB), "\r".repeat(MB), ">".repeat(4900).concat("\n").repeat(200), "- **B:** x\n".repeat(90000), ...perLine]) {
    const start = Date.now();
    analyzeText(doc);
    assert.ok(Date.now() - start < 5000);
  }
  const json = JSON.stringify(Array.from({ length: 80000 }, (_, i) => `robust \u2014 ${i}`), null, 1);
  const start = Date.now();
  analyzeJson(json, {});
  assert.ok(Date.now() - start < 5000);
  // Long entries in the consumer's own phrase lists stay cheap too.
  const t0 = Date.now();
  buildLexicon({ allow: [",".repeat(200000), "robust" + ":".repeat(200000)], extra: [" ".repeat(200000) + "x"] });
  unusedAllowPhrases({ allow: [",".repeat(200000)] });
  assert.ok(Date.now() - t0 < 1000);
});
