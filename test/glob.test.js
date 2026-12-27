import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileGlobs, confinedFile, walk, matchSegment, expandBraces } from "../src/glob.js";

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
