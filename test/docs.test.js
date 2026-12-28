// The docs make promises about the code: which inputs exist, what each
// check can cost, which phrases are flagged, what the comment looks like.
// These tests fail when a promise and the code drift apart.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeText, applyRepetition, CHECKS, CHECK_CAPS, THRESHOLD_SPECS } from "../src/engine.js";
import { LEXICAL_PATTERNS } from "../src/patterns.js";
import { DEFAULTS, KEYS } from "../src/config.js";
import { renderMarkdown, summarize } from "../src/report.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const README = read("README.md");
const DOCS = ["README.md", "SECURITY.md", "CONTRIBUTING.md", "CHANGELOG.md"];

// Rows of the first Markdown table after a heading or marker line.
function tableAfter(text, marker) {
  const at = text.indexOf(marker);
  assert.ok(at !== -1, `README has "${marker}"`);
  const lines = text.slice(at).split("\n");
  const start = lines.findIndex((l) => l.startsWith("|"));
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith("|"); i++) {
    rows.push(lines[i].slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim()));
  }
  return rows;
}
const code = (cell) => cell.replace(/^`|`$/g, "");

test("the Quick start in the README is the workflow that runs in this repository", () => {
  const block = /## Quick start[\s\S]*?```yaml\n([\s\S]*?)```/.exec(README)[1];
  const example = read(".github", "workflows", "example.yml");
  assert.match(example, /^# .*\n/, "example.yml starts with its one comment line");
  assert.equal(block, example.replace(/^#.*\n/, ""));
});

test("action.yml, the config keys, and the inputs table list the same inputs", () => {
  const action = read("action.yml");
  const section = /\ninputs:\n([\s\S]*?)\noutputs:\n/.exec(action)[1];
  const declared = [...section.matchAll(/^ {2}([a-z-]+):\n((?: {4}.*\n?)+)/gm)].map((m) => ({ name: m[1], body: m[2] }));
  const names = declared.map((d) => d.name);
  assert.deepEqual(names, [...KEYS, "config", "github-token"]);
  for (const d of declared) {
    // An empty default means "not set", so the config input can fill it.
    if (d.name === "github-token") assert.match(d.body, /default: \$\{\{ github\.token \}\}/);
    else assert.match(d.body, /default: ''/, d.name);
    assert.match(d.body, /required: false/, d.name);
  }
  const rows = tableAfter(README, "## Inputs");
  assert.deepEqual(rows.map((r) => code(r[0])), names);
  const shown = Object.fromEntries(rows.map((r) => [code(r[0]), code(r[1])]));
  for (const key of ["min-score", "fail-on", "comment", "comment-key", "max-files", "max-file-bytes", "changed-only", "annotations"]) {
    assert.equal(shown[key], String(DEFAULTS[key]), key);
  }
  const outputs = [...action.slice(action.indexOf("\noutputs:\n")).matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1]);
  assert.deepEqual(tableAfter(README, "## Outputs").map((r) => code(r[0])), outputs);
  assert.match(action, /\n {2}using: node24\n {2}main: src\/main\.js\n/);
});

test("the checks table shows every check with its real cap", () => {
  const rows = tableAfter(README, "The ten checks:");
  assert.deepEqual(rows.map((r) => [code(r[0]), Number(r[2])]), CHECKS.map((c) => [c, CHECK_CAPS[c]]));
  assert.equal(CHECKS.length, 10);
});

test("the thresholds table shows every threshold with its real default", () => {
  const rows = tableAfter(README, "### Thresholds");
  assert.deepEqual(rows.map((r) => [code(r[0]), Number(r[1])]), Object.entries(THRESHOLD_SPECS).map(([k, s]) => [k, s.default]));
  for (const [name, spec] of Object.entries(THRESHOLD_SPECS)) {
    assert.ok(spec.default >= spec.min && spec.default <= spec.max, name);
    if (spec.integer) assert.ok(Number.isInteger(spec.default), name);
  }
});

test("the phrase list in the README is the built-in list", () => {
  const block = /The built-in phrase list:\n\n```text\n([\s\S]*?)```/.exec(README)[1];
  const listed = block.replace(/\n/g, " ").split(",").map((s) => s.trim()).filter(Boolean);
  const labels = LEXICAL_PATTERNS.map((p) => p.label);
  assert.deepEqual(listed, labels);
  assert.equal(new Set(labels).size, labels.length, "labels are unique");
  for (const p of LEXICAL_PATTERNS) {
    assert.ok(p.regex.global && p.regex.ignoreCase, p.label);
    assert.ok(p.hint && /[.!?]$/.test(p.hint), `${p.label} has a hint that ends a sentence`);
  }
});

test("the sample comment in the README is what the action writes", () => {
  const r = analyzeText(read("test", "fixtures", "sloppy.markdown"), { file: "docs/remote-work.md" });
  const body = renderMarkdown({ results: [r], summary: summarize([r], 70), minScore: 70, failOn: "error", key: "default" });
  const shown = /<!-- sample:start -->\n([\s\S]*?)\n<!-- sample:end -->/.exec(README)[1];
  assert.equal(shown, body, `Paste this between the sample markers in README.md:\n\n${body}\n`);
});

test("this repository's docs pass their own check", () => {
  const results = DOCS.map((f) => analyzeText(read(f), { file: f }));
  applyRepetition(results, new Set(CHECKS));
  for (const r of results) {
    assert.ok(r.score >= 85, `${r.file} scored ${r.score}: ${r.deductions.map((d) => d.reason).join("; ")}`);
  }
});

test("links between the docs point at files that exist", () => {
  for (const f of DOCS) {
    for (const m of read(f).matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^(https?:|#|mailto:)/.test(target)) continue;
      assert.ok(fs.existsSync(path.join(ROOT, target.split("#")[0])), `${f} links to ${target}`);
    }
  }
});

test("the version is the same everywhere", () => {
  const { version } = JSON.parse(read("package.json"));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(/^## (\d+\.\d+\.\d+)$/m.exec(read("CHANGELOG.md"))[1], version, "the newest changelog entry");
});

test("workflows pin every action to a commit, with the release in a comment", () => {
  const dir = path.join(ROOT, ".github", "workflows");
  let seen = 0;
  for (const f of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)) {
      const [, ref, rest] = m;
      seen++;
      // The action under test, and the released action the Quick start shows.
      if (ref === "./" || ref === "ombharatiya/humanlint@v1") continue;
      assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${f}: ${ref}`);
      assert.match(rest, /^ # v\d+\.\d+\.\d+$/, `${f}: ${ref} names its release`);
    }
    assert.match(text, /^permissions:\n {2}contents: read$/m, `${f} starts from read-only permissions`);
    if (f !== "example.yml") assert.match(text, /timeout-minutes: \d+/, `${f} has a timeout`);
  }
  assert.ok(seen >= 6);
});

test("no em or en dashes in the repository's own text", () => {
  // The same rule CI enforces with grep, so it also fails locally.
  const skip = new Set([".git", "node_modules", ".claude", "coverage"]);
  const exts = new Set([".md", ".markdown", ".js", ".mjs", ".yml", ".html", ".css", ".json", ".svg"]);
  const bad = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(d.name)) continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (d.isFile() && exts.has(path.extname(d.name)) && /[\u2013\u2014]/.test(fs.readFileSync(p, "utf8"))) bad.push(path.relative(ROOT, p));
    }
  };
  walk(ROOT);
  assert.deepEqual(bad, []);
});

test("the action's runtime code starts no processes and evaluates nothing", () => {
  for (const f of fs.readdirSync(path.join(ROOT, "src"))) {
    const source = read("src", f);
    assert.doesNotMatch(source, /child_process|\beval\(|new Function|\bimport\(|\brequire\(/, f);
  }
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

// CONTRIBUTING says the engine modules run in any JavaScript runtime. Other
// projects load these four files as they are, so a Node import here breaks
// them without breaking anything in this repository.
test("the engine modules import only each other and use nothing from Node", () => {
  const portable = ["engine.js", "patterns.js", "markdown.js", "format.js"];
  const table = tableAfter(read("CONTRIBUTING.md"), "## Where things live").map((row) => row[0]);
  assert.deepEqual(table.slice(0, 4).map((cell) => cell.replace(/`/g, "")).sort(), portable.map((f) => `src/${f}`).sort(), "the first four rows of the table are these modules");
  for (const f of portable) {
    const source = read("src", f);
    const imports = [...source.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm)].map((m) => m[1] || m[2]);
    for (const spec of imports) assert.ok(spec.startsWith("./") && portable.includes(spec.slice(2)), `${f} imports ${spec}`);
    assert.doesNotMatch(source, /\bnode:|\brequire\(|\bprocess\.|\bBuffer\b|\bimport\(/, f);
  }
});
