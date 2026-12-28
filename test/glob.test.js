import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileGlobs, confinedFile, walk, matchSegment, expandBraces } from "../src/glob.js";
import { readCapped, selectFiles } from "../src/audit.js";

function tmpWorkspace() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-")));
  const w = (p, s = "x") => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s); };
  w("README.md"); w("docs/a.md"); w("docs/deep/b.mdx"); w("docs/c.txt"); w(".github/x.md"); w("node_modules/pkg/r.md");
  return root;
}

test("segment matcher", () => {
  assert.ok(matchSegment("*.md", "a.md"));
  assert.ok(!matchSegment("*.md", "a.mdx"));
  assert.ok(matchSegment("a?c", "abc"));
  assert.ok(matchSegment("[ab]x", "bx"));
  assert.ok(!matchSegment("[!ab]x", "ax"));
  assert.ok(matchSegment("[a-c]*", "cat"));
  const start = Date.now();
  assert.ok(!matchSegment("*a*a*a*a*a*a*a*a*b", "a".repeat(3000)));
  assert.ok(Date.now() - start < 1000);
});

test("brace expansion is bounded", () => {
  assert.deepEqual(expandBraces("*.{md,mdx}").sort(), ["*.md", "*.mdx"]);
  assert.throws(() => expandBraces("{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}"), /too many/);
});

test("globs include, exclude, and skip dotfiles by default", () => {
  const m = compileGlobs(["**/*.md", "**/*.mdx", "!docs/deep/**"]);
  assert.ok(m("README.md"));
  assert.ok(m("docs/a.md"));
  assert.ok(!m("docs/deep/b.mdx"));
  assert.ok(!m(".github/x.md"));
  assert.ok(compileGlobs([".github/*.md"])(".github/x.md"));
});

test("globs that escape the workspace are rejected", () => {
  assert.throws(() => compileGlobs(["../*.md"]), /\.\./);
  assert.throws(() => compileGlobs(["docs/../../etc/*"]), /\.\./);
  assert.throws(() => compileGlobs(["/etc/passwd"]), /relative/);
  assert.throws(() => compileGlobs(["C:/x/*.md"]), /relative/);
  assert.throws(() => compileGlobs(["docs\\a.md"]), /relative/);
});

test("walk finds matches and skips node_modules and .git", () => {
  const root = tmpWorkspace();
  const files = walk(root, compileGlobs(["**/*.md", "**/*.mdx"]));
  assert.deepEqual(files, ["README.md", "docs/a.md", "docs/deep/b.mdx"]);
});

test("symlinks are never followed", () => {
  const root = tmpWorkspace();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-out-")));
  fs.writeFileSync(path.join(outside, "secret.md"), "secret");
  fs.symlinkSync(path.join(outside, "secret.md"), path.join(root, "link.md"));
  fs.symlinkSync(outside, path.join(root, "linkdir"));
  const files = walk(root, compileGlobs(["**/*.md"]));
  assert.ok(!files.includes("link.md"));
  assert.ok(!files.some((f) => f.startsWith("linkdir/")));
  assert.equal(confinedFile(root, "link.md"), null);
  assert.equal(confinedFile(root, "linkdir/secret.md"), null);
});

test("confinedFile rejects traversal and odd paths", () => {
  const root = tmpWorkspace();
  assert.ok(confinedFile(root, "docs/a.md"));
  for (const bad of ["../x.md", "docs/../../x.md", "/etc/passwd", "docs//a.md", "docs\\a.md", "a\0b", "", "docs"]) {
    assert.equal(confinedFile(root, bad), null, bad);
  }
});

test("a trailing slash means everything under the directory", () => {
  const m = compileGlobs(["docs/", "!docs/deep/"]);
  assert.ok(m("docs/a.md"));
  assert.ok(m("docs/c.txt"));
  assert.ok(!m("docs/deep/b.mdx"));
  assert.ok(!m("README.md"));
});

test("node_modules and .git never match, even for paths that did not come from a walk", () => {
  const m = compileGlobs(["**/*.md"]);
  assert.ok(!m("node_modules/pkg/README.md"));
  assert.ok(!m("packages/a/node_modules/x/README.md"));
  assert.ok(!m(".git/x.md"));
});

test("skipDir prunes folders that cannot hold a match", () => {
  const narrow = compileGlobs(["docs/**/*.md", ".github/*.md", "!docs/archive/**"]);
  assert.equal(narrow.skipDir("src"), true);
  assert.equal(narrow.skipDir("docs"), false);
  assert.equal(narrow.skipDir("docs/deep/er"), false);
  assert.equal(narrow.skipDir("docs/archive"), true);
  assert.equal(narrow.skipDir(".github"), false);
  assert.equal(narrow.skipDir(".github/workflows"), true, "the pattern has no room for a deeper file");
  const wide = compileGlobs(["**/*.md"]);
  assert.equal(wide.skipDir("src/deep"), false);
  assert.equal(wide.skipDir(".github"), true, "** does not enter dot folders");
  assert.equal(wide.skipDir("node_modules"), true);
  assert.equal(compileGlobs(["README.md"]).skipDir("docs"), true);
});

test("an exclude covers hidden folders too, the same way for a walk and for a list of changed files", () => {
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, "docs", ".drafts"));
  fs.writeFileSync(path.join(root, "docs", ".drafts", "a.md"), "x");
  const globs = ["docs/.drafts/*.md", "docs/*.md", "!docs/**"];
  const match = compileGlobs(globs);
  assert.equal(match("docs/.drafts/a.md"), false);
  assert.deepEqual(walk(root, match), []);
  assert.deepEqual(selectFiles(root, globs, ["docs/.drafts/a.md", "docs/a.md"]).files, []);
  // Without the exclude, the hidden folder is reachable because the glob names it.
  assert.deepEqual(walk(root, compileGlobs(["docs/.drafts/*.md"])), ["docs/.drafts/a.md"]);
});

test("walk and match agree on random trees and globs", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "humanlint-fuzz-")));
  const names = ["a", "b", ".h", "docs", "node_modules", "x.md", "y.md", ".z.md", "c.txt"];
  let seed = 7;
  const rand = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const files = new Set();
  for (let i = 0; i < 120; i++) {
    const depth = 1 + rand(4);
    const segs = Array.from({ length: depth }, (_, d) => (d === depth - 1 ? names[5 + rand(4)] : names[rand(5)]));
    files.add(segs.join("/"));
  }
  for (const f of files) {
    try {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), "x");
    } catch {
      files.delete(f); // a file already sits where this folder would go
    }
  }
  const all = walk(root, Object.assign(() => true, { skipDir: () => false }));
  const parts = ["**", "*", "docs", "a", ".h", "*.md", "?.md", ".*", "{a,b}", "[ab]", "x.md", "**/*.md", ".z.md"];
  for (let round = 0; round < 400; round++) {
    const globs = Array.from({ length: 1 + rand(3) }, () => (rand(4) === 0 ? "!" : "") + Array.from({ length: 1 + rand(3) }, () => parts[rand(parts.length)]).join("/"));
    const match = compileGlobs(globs);
    assert.deepEqual(walk(root, match), all.filter((f) => match(f)), globs.join("  "));
  }
});

test("walk does not enter pruned folders, so narrow globs keep it under the entry limit", () => {
  const root = tmpWorkspace();
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(root, "node_modules", "pkg", `f${i}.js`), "x");
  fs.mkdirSync(path.join(root, "build"));
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(root, "build", `out${i}.md`), "x");
  assert.deepEqual(walk(root, compileGlobs(["docs/**/*.md"]), { maxEntries: 10 }), ["docs/a.md"]);
  assert.throws(() => walk(root, compileGlobs(["**/*.md"]), { maxEntries: 10 }), /Narrow "files"/);
});

test("selectFiles reports changed files that are missing from the workspace", () => {
  const root = tmpWorkspace();
  const sel = selectFiles(root, ["**/*.md"], ["docs/a.md", "docs/new.md", "docs/c.txt", "../x.md", "docs\\a.md", 7]);
  assert.deepEqual(sel.files, ["docs/a.md"]);
  assert.deepEqual(sel.missing, ["docs/new.md"]);
  assert.deepEqual(selectFiles(root, ["**/*.md"], null), { files: ["README.md", "docs/a.md"], missing: [] });
});

test("readCapped reads text, and refuses large, binary, and symlinked files", () => {
  const root = tmpWorkspace();
  const file = (name, data) => { const p = path.join(root, name); fs.writeFileSync(p, data); return p; };
  assert.deepEqual(readCapped(file("ok.md", "hello"), 5), { text: "hello" });
  assert.match(readCapped(file("big.md", "x".repeat(11)), 10).skipped, /larger than 10 bytes/);
  assert.equal(readCapped(file("bin.md", Buffer.from([104, 0, 105])), 100).skipped, "looks binary");
  assert.deepEqual(readCapped(file("empty.md", ""), 100), { text: "" });
  assert.equal(readCapped(path.join(root, "nope.md"), 100).skipped, "could not be read");
  assert.equal(readCapped(path.join(root, "docs"), 100).skipped, "not a regular file");
  fs.symlinkSync(path.join(root, "ok.md"), path.join(root, "link.md"));
  assert.equal(readCapped(path.join(root, "link.md"), 100).skipped, "could not be read");
});
