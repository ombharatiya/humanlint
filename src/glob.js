// Glob matching and workspace-confined file discovery.
//
// Globs are matched segment by segment with a small wildcard matcher instead
// of being compiled to regex, so a hostile pattern cannot cause catastrophic
// backtracking. Supported syntax: *, ?, **, [abc], [a-z], [!a], {a,b}, a
// trailing / for "everything under this directory", and a leading ! to
// exclude.

import fs from "node:fs";
import path from "node:path";

const MAX_BRACE_EXPANSIONS = 64;
const MAX_PATTERN_LEN = 512;
export const SKIP_DIRS = new Set([".git", "node_modules"]);

export function expandBraces(pattern) {
  const out = [];
  const stack = [pattern];
  while (stack.length) {
    const p = stack.pop();
    const open = p.indexOf("{");
    if (open === -1) { out.push(p); continue; }
    let depth = 0;
    let close = -1;
    for (let i = open; i < p.length; i++) {
      if (p[i] === "{") depth++;
      else if (p[i] === "}" && --depth === 0) { close = i; break; }
    }
    if (close === -1) { out.push(p); continue; }
    const body = p.slice(open + 1, close);
    const parts = [];
    let d = 0;
    let last = 0;
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "{") d++;
      else if (body[i] === "}") d--;
      else if (body[i] === "," && d === 0) { parts.push(body.slice(last, i)); last = i + 1; }
    }
    parts.push(body.slice(last));
    for (const part of parts) stack.push(p.slice(0, open) + part + p.slice(close + 1));
    if (out.length + stack.length > MAX_BRACE_EXPANSIONS) {
      throw new Error(`Glob "${pattern}" expands to too many alternatives.`);
    }
  }
  return out;
}

// Match one path segment against one pattern segment. Iterative two-pointer
// algorithm with a single backtrack point: linear in practice, O(n*m) worst.
export function matchSegment(pat, str) {
  let p = 0;
  let s = 0;
  let starP = -1;
  let starS = -1;
  while (s < str.length) {
    if (p < pat.length) {
      const c = pat[p];
      if (c === "*") {
        starP = p++;
        starS = s;
        continue;
      }
      if (c === "[") {
        const r = matchClass(pat, p, str[s]);
        if (r.end !== -1) {
          if (r.ok) { p = r.end; s++; continue; }
        } else if (str[s] === "[") { p++; s++; continue; }
      } else if (c === "?") {
        p++; s++; continue;
      } else if (c === "\\" && p + 1 < pat.length) {
        if (pat[p + 1] === str[s]) { p += 2; s++; continue; }
      } else if (c === str[s]) {
        p++; s++; continue;
      }
    }
    if (starP !== -1) {
      p = starP + 1;
      s = ++starS;
      continue;
    }
    return false;
  }
  while (p < pat.length && pat[p] === "*") p++;
  return p === pat.length;
}

function matchClass(pat, i, ch) {
  let j = i + 1;
  let negate = false;
  if (pat[j] === "!" || pat[j] === "^") { negate = true; j++; }
  let ok = false;
  let first = true;
  while (j < pat.length && (pat[j] !== "]" || first)) {
    first = false;
    if (pat[j + 1] === "-" && pat[j + 2] !== undefined && pat[j + 2] !== "]") {
      if (ch >= pat[j] && ch <= pat[j + 2]) ok = true;
      j += 3;
    } else {
      if (ch === pat[j]) ok = true;
      j++;
    }
  }
  if (j >= pat.length) return { end: -1, ok: false };
  return { end: j + 1, ok: negate ? !ok : ok };
}

// With `dot`, wildcards also match names that start with a dot. Excludes
// use it: "!docs/**" means everything under docs, hidden folders included.
function matchSegments(pSegs, sSegs, dot = false) {
  const memo = new Map();
  const go = (pi, si) => {
    const key = pi * 10007 + si;
    if (memo.has(key)) return memo.get(key);
    let res;
    if (pi === pSegs.length) res = si === sSegs.length;
    else if (pSegs[pi] === "**") {
      res = go(pi + 1, si) || (si < sSegs.length && (dot || !sSegs[si].startsWith(".")) && go(pi, si + 1));
    } else if (si === sSegs.length) res = false;
    else {
      const seg = sSegs[si];
      // Like most glob tools, * does not match dotfiles unless the pattern says so.
      const dotOk = dot || !seg.startsWith(".") || pSegs[pi].startsWith(".");
      res = dotOk && matchSegment(pSegs[pi], seg) && go(pi + 1, si + 1);
    }
    memo.set(key, res);
    return res;
  };
  return go(0, 0);
}

export function validatePattern(raw) {
  const pattern = raw.trim();
  if (pattern.length > MAX_PATTERN_LEN) throw new Error("Glob pattern is too long.");
  const body = pattern.startsWith("!") ? pattern.slice(1) : pattern;
  if (body.startsWith("/") || /^[A-Za-z]:[\\/]/.test(body) || body.includes("\\")) {
    throw new Error(`Glob "${pattern}" must be a relative path inside the workspace.`);
  }
  if (body.split("/").some((s) => s === "..")) {
    throw new Error(`Glob "${pattern}" must not contain '..'.`);
  }
  return pattern;
}

// Can a file somewhere under this directory match the pattern?
function mayContain(pSegs, dSegs) {
  const memo = new Map();
  const go = (pi, di) => {
    const key = pi * 10007 + di;
    if (memo.has(key)) return memo.get(key);
    let res;
    if (di === dSegs.length) res = pi < pSegs.length;
    else if (pi === pSegs.length) res = false;
    else if (pSegs[pi] === "**") res = go(pi + 1, di) || (!dSegs[di].startsWith(".") && go(pi, di + 1));
    else {
      const seg = dSegs[di];
      const dotOk = !seg.startsWith(".") || pSegs[pi].startsWith(".");
      res = dotOk && matchSegment(pSegs[pi], seg) && go(pi + 1, di + 1);
    }
    memo.set(key, res);
    return res;
  };
  return go(0, 0);
}

/**
 * Build a matcher from a list of globs. "!" patterns exclude, wherever they
 * appear in the list, and they also cover names that start with a dot. The
 * returned function takes a relative POSIX path. Its
 * `skipDir(relDir)` method tells a directory walk which subtrees cannot hold
 * a match, so narrow globs keep the walk small.
 */
export function compileGlobs(patterns) {
  const include = [];
  const exclude = [];
  for (const raw of patterns) {
    if (!raw || !raw.trim()) continue;
    const p = validatePattern(raw);
    const neg = p.startsWith("!");
    let body = (neg ? p.slice(1) : p).replace(/^\.\//, "");
    if (body.endsWith("/")) body += "**";
    for (const e of expandBraces(body)) {
      (neg ? exclude : include).push(e.split("/").filter((s) => s !== ""));
    }
  }
  const match = (relPath) => {
    const segs = relPath.split("/");
    if (segs.some((s) => SKIP_DIRS.has(s))) return false;
    if (!include.some((p) => matchSegments(p, segs))) return false;
    return !exclude.some((p) => matchSegments(p, segs, true));
  };
  match.skipDir = (relDir) => {
    const segs = relDir.split("/");
    if (segs.some((s) => SKIP_DIRS.has(s))) return true;
    if (exclude.some((p) => p[p.length - 1] === "**" && matchSegments(p, segs, true))) return true;
    return !include.some((p) => mayContain(p, segs));
  };
  return match;
}

// Confirm that relPath names a regular file inside the workspace, reached
// without symlinks. Returns the absolute path or null.
export function confinedFile(workspaceReal, relPath) {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 4096) return null;
  if (relPath.includes("\0") || relPath.includes("\\")) return null;
  if (path.isAbsolute(relPath)) return null;
  const segs = relPath.split("/");
  if (segs.some((s) => s === ".." || s === "")) return null;
  let cur = workspaceReal;
  for (let i = 0; i < segs.length; i++) {
    cur = path.join(cur, segs[i]);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch {
      return null;
    }
    if (st.isSymbolicLink()) return null;
    if (i < segs.length - 1 && !st.isDirectory()) return null;
    if (i === segs.length - 1 && !st.isFile()) return null;
  }
  const real = fs.realpathSync(cur);
  if (real !== cur || !real.startsWith(workspaceReal + path.sep)) return null;
  return real;
}

// Walk the workspace without following symlinks. Returns sorted relative
// POSIX paths of regular files that match. Directories that cannot hold a
// match are not entered.
export function walk(workspaceReal, match, { maxEntries = 200000 } = {}) {
  const out = [];
  let entries = 0;
  const stack = [""];
  while (stack.length) {
    const rel = stack.pop();
    const abs = rel ? path.join(workspaceReal, rel) : workspaceReal;
    let list;
    try {
      list = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of list) {
      if (++entries > maxEntries) {
        throw new Error(`More than ${maxEntries} files and folders to search. Narrow "files" to the folders that hold your prose, for example "docs/**/*.md".`);
      }
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      if (d.isSymbolicLink()) continue;
      if (d.isDirectory()) {
        const skip = match.skipDir ? match.skipDir(childRel) : SKIP_DIRS.has(d.name);
        if (!skip) stack.push(childRel);
      } else if (d.isFile() && match(childRel)) {
        out.push(childRel);
      }
    }
  }
  return out.sort();
}
