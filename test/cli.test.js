import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/humanlint.js", import.meta.url));
const SLOPPY = fs.readFileSync(new URL("./fixtures/sloppy.markdown", import.meta.url), "utf8");
const CLEAN = fs.readFileSync(new URL("./fixtures/clean.markdown", import.meta.url), "utf8");
const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function project(files = { "clean.md": CLEAN, "sloppy.md": SLOPPY }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-cli-")));
  for (const [p, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), s);
  }
  return root;
}

function cli(args, { cwd = project(), input } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, input, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("--help lists every option and --version matches package.json", () => {
  const help = cli(["--help"]);
  assert.equal(help.code, 0);
  for (const opt of ["--min-score", "--fail-on", "--checks", "--extra-phrase", "--allow-phrase", "--threshold", "--baseline", "--meta", "--config", "--json", "--verbose", "--version", "--help"]) {
    assert.ok(help.out.includes(opt), opt);
  }
  assert.match(help.out, /Exit codes: 0 pass, 1 a file scored below --min-score, 2 usage error\./);
  assert.ok(help.out.split("\n").every((l) => l.length <= 80), "help fits an 80-column terminal");
  assert.deepEqual(cli(["-h"]).out, help.out);
  assert.equal(cli(["--version"]).out, `humanlint ${VERSION}\n`);
  assert.equal(cli(["-V"]).out, `humanlint ${VERSION}\n`);
});

test("exit code: 0 when every file passes, 1 when one is below the minimum", () => {
  assert.equal(cli(["clean.md"]).code, 0);
  const fail = cli(["clean.md", "sloppy.md"]);
  assert.equal(fail.code, 1);
  assert.match(fail.out, /^FAIL: 1 of 2 files scored below 70\./m);
  assert.match(fail.out, /^sloppy\.md: \d+ \(sloppy\)$/m);
  assert.equal(cli(["sloppy.md", "--fail-on", "never"]).code, 0);
  assert.equal(cli(["sloppy.md", "--min-score=0"]).code, 0);
  assert.equal(cli(["clean.md", "--min-score", "100", "--threshold", "min-cv=5"]).code, 1);
});

test("with no paths it checks the Markdown under the current folder", () => {
  const cwd = project({ "README.md": CLEAN, "docs/guide.mdx": CLEAN, "node_modules/pkg/README.md": SLOPPY, "notes.txt": SLOPPY });
  const r = cli([], { cwd });
  assert.equal(r.code, 0);
  assert.match(r.out, /^README\.md /m);
  assert.match(r.out, /^docs\/guide\.mdx /m);
  assert.doesNotMatch(r.out, /node_modules|notes\.txt/);
  assert.equal(cli([], { cwd: project({ "a.txt": "x" }) }).out, "No files matched.\n");
});

test("a folder argument means the Markdown inside it", () => {
  const cwd = project({ "README.md": SLOPPY, "docs/a.md": CLEAN, "docs/deep/b.md": CLEAN });
  const r = cli(["docs"], { cwd });
  assert.equal(r.code, 0);
  assert.match(r.out, /^docs\/a\.md /m);
  assert.match(r.out, /^docs\/deep\/b\.md /m);
  assert.doesNotMatch(r.out, /README/);
  assert.match(cli(["."], { cwd }).out, /^README\.md /m);
});

test("a file named outright is read as is, even when its name looks like a glob", () => {
  const cwd = project({ "notes[1].md": SLOPPY, "notes1.md": CLEAN, "a{b,c}.md": CLEAN });
  const r = cli(["notes[1].md", "a{b,c}.md"], { cwd });
  assert.equal(r.code, 1);
  assert.match(r.out, /^notes\[1\]\.md +\d+ +sloppy/m);
  assert.match(r.out, /^a\{b,c\}\.md +100/m);
  assert.doesNotMatch(r.out, /notes1\.md/);
  assert.match(cli(["*.md", "--fail-on", "never"], { cwd }).out, /notes1\.md/, "a real glob still works");
});

test("a folder named outright is walked as is, whatever its name", () => {
  const cwd = project({ "[draft]/a.md": SLOPPY, "!notes/b.md": CLEAN, "draft/c.md": CLEAN, "docs/.hidden/d.md": SLOPPY, "docs/node_modules/e.md": SLOPPY, "docs/f.md": CLEAN, ".github/g.md": CLEAN, "..intro.md": CLEAN, "-dash.md": CLEAN });
  const odd = cli(["[draft]", "!notes"], { cwd });
  assert.equal(odd.code, 1);
  assert.match(odd.out, /^\[draft\]\/a\.md +\d+ +sloppy/m);
  assert.match(odd.out, /^!notes\/b\.md +100/m);
  assert.doesNotMatch(odd.out, /draft\/c\.md/);
  const docs = cli(["docs"], { cwd });
  assert.equal(docs.code, 0, "hidden folders and node_modules below it are skipped");
  assert.match(docs.out, /^docs\/f\.md /m);
  assert.match(cli([".github"], { cwd }).out, /^\.github\/g\.md /m, "a hidden folder you name is read");
  assert.match(cli(["..intro.md"], { cwd }).out, /^\.\.intro\.md +100/m, "a name that starts with two dots is inside the folder");
  assert.match(cli(["--", "-dash.md"], { cwd }).out, /^-dash\.md +100/m);
  assert.match(cli(["--baseline", "[draft]", "docs"], { cwd }).err, /--baseline cannot take the folder \[draft\]/);
});

test("a path that does not exist is an error, not a silent pass", () => {
  const typo = cli(["READNE.md"]);
  assert.equal(typo.code, 2);
  assert.equal(typo.out, "");
  assert.match(typo.err, /^humanlint: No such file or folder: READNE\.md\nRun humanlint --help for usage\.\n$/);
  const outside = cli([path.join(os.tmpdir(), "..")]);
  assert.equal(outside.code, 2);
  assert.match(outside.err, /outside the current folder/);
});

test("bad options exit 2 with a message that says what to type", () => {
  const cases = [
    [["--nope"], /Unknown option --nope\./],
    [["--min-score"], /--min-score needs a value\./],
    [["--min-score=", "clean.md"], /--min-score needs a value\./],
    [["--config=", "clean.md"], /--config needs a value\./],
    [["--min-score", "abc", "clean.md"], /"min-score" must be a whole number from 0 to 100, got "abc"\./],
    [["--threshold", "min-cv", "clean.md"], /--threshold takes NAME=NUMBER, for example --threshold min-cv=0\.45\. Got "min-cv"\./],
    [["--threshold", "nope=1", "clean.md"], /Unknown threshold "nope"\. Known thresholds: /],
    [["--threshold", "monotone-min-run=0", "clean.md"], /whole number from 2 to 1000/],
    [["--checks", "spelling", "clean.md"], /Unknown check "spelling"\. Known checks: /],
    [["--fail-on", "warn", "clean.md"], /"fail-on" must be "error" or "never"/],
    [["--config", "missing.yml", "clean.md"], /Cannot read the --config file missing\.yml\./],
  ];
  for (const [args, message] of cases) {
    const r = cli(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.err, message, args.join(" "));
    assert.equal(r.out, "", args.join(" "));
  }
});

test("- reads one document from standard input", () => {
  const r = cli(["-"], { input: "We utilize a robust plan in order to delve.\n" });
  assert.equal(r.code, 0);
  assert.match(r.out, /^<stdin> +82 +mixed +9$/m);
  assert.equal(cli(["-"], { input: SLOPPY }).code, 1);
  const both = cli(["-", "clean.md", "--verbose"], { input: "Plain text.\n" });
  assert.match(both.out, /^<stdin>: 100/m);
  assert.match(both.out, /^clean\.md: 100/m);
  assert.equal(cli(["-"], { input: "" }).code, 0);
  const cwd = project({ "small.yml": "max-file-bytes: 2048\n" });
  const big = cli(["-", "--config", "small.yml"], { cwd, input: "word ".repeat(200000) });
  assert.equal(big.code, 2);
  assert.match(big.err, /Standard input is larger than 2048 bytes\./);
});

test("--json prints the whole report as JSON", () => {
  const r = cli(["sloppy.md", "--json"]);
  assert.equal(r.code, 1);
  const report = JSON.parse(r.out);
  assert.equal(report.summary.failing, 1);
  assert.equal(report.minScore, 70);
  assert.equal(report.results[0].file, "sloppy.md");
  const f = report.results[0].findings.find((x) => x.check === "lexical");
  assert.equal(SLOPPY.slice(f.start, f.end).toLowerCase(), f.match.toLowerCase());
  assert.equal(report.thresholds["min-cv"], 0.5);
});

test("options compose: checks, phrases, config file, baseline, meta", () => {
  const cwd = project({
    "post.md": "We have synergy. It is robust.\n",
    "meta.json": JSON.stringify({ title: "A robust \u2014 plan" }),
    "ref/a.md": CLEAN,
    "humanlint.yml": "min-score: 99\nextra-phrases:\n  - synergy\n",
  });
  const cfg = cli(["post.md", "--config", "humanlint.yml"], { cwd });
  assert.equal(cfg.code, 1);
  assert.match(cfg.out, /2 filler phrases: synergy, robust\./);
  assert.equal(cli(["post.md", "--config", "humanlint.yml", "--min-score", "50"], { cwd }).code, 0, "a flag wins over the config file");
  assert.equal(cli(["post.md", "--checks=-lexical", "--min-score", "100"], { cwd }).code, 0);
  assert.equal(cli(["post.md", "--allow-phrase", "robust", "--min-score", "100"], { cwd }).code, 0);
  const meta = cli(["post.md", "--meta", "meta.json", "--verbose"], { cwd });
  assert.match(meta.out, /^meta\.json: 93 /m);
  assert.match(meta.out, /Em dash \(U\+2014\) in title\./);
  const base = cli(["post.md", "--baseline", "ref/*.md"], { cwd });
  assert.match(base.out, /^Baseline: 1 file\. Thresholds from it: /m);
  assert.match(cli(["post.md", "--baseline", "ref"], { cwd }).out, /^Baseline: 1 file\./m, "a folder works too");
  assert.equal(cli(["post.md", "--baseline", "nope"], { cwd }).code, 2);
  assert.match(cli(["post.md", "--allow-phrase", "robus"], { cwd }).out, /^note: allow-phrases: "robus" did not match/m);
});

test("symlinks are reported, not followed", () => {
  const cwd = project({ "real.md": CLEAN });
  fs.symlinkSync(path.join(cwd, "real.md"), path.join(cwd, "link.md"));
  const r = cli(["link.md"], { cwd });
  assert.equal(r.code, 0);
  assert.match(r.out, /^note: Skipped link\.md: not a regular file inside the workspace\. Symlinks are not followed\.$/m);
});

test("names with terminal escape sequences are printed inert", () => {
  const cwd = project({ "a\u001b[31mred.md": CLEAN });
  const r = cli(["."], { cwd });
  assert.ok(!r.out.includes("\u001b"), JSON.stringify(r.out));
});
