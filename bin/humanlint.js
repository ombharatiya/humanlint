#!/usr/bin/env node
// Local CLI. Same engine and defaults as the action.

import fs from "node:fs";
import path from "node:path";
import { resolveConfig } from "../src/config.js";
import { selectFiles, runAudit } from "../src/audit.js";
import { walk, SKIP_DIRS } from "../src/glob.js";
import { summarize, textReport } from "../src/report.js";
import { logSafe } from "../src/escape.js";

const HELP = `Usage: humanlint [options] [files, folders, or globs...]

Scores Markdown prose from 0 to 100 and shows what cost points.
With no paths, it checks every .md and .mdx file under the current folder.
Use - to read one document from standard input, and -- before a path
that starts with a dash.

Options:
  --min-score N          Lowest passing score, 0 to 100 (default 70)
  --fail-on error|never  "never" reports without failing (default error)
  --checks LIST          Comma list. "-typography" turns one check off,
                         "lexical,rhythm" runs only those
  --extra-phrase TEXT    Also flag this phrase (repeatable)
  --allow-phrase TEXT    Stop flagging this built-in phrase (repeatable)
  --threshold NAME=N     Override one threshold (repeatable)
  --baseline GLOB        Writing you trust, to calibrate thresholds (repeatable)
  --meta GLOB            JSON files whose strings are checked (repeatable)
  --config FILE          YAML or JSON file with the same keys as the action
  --json                 Print the full report as JSON
  -v, --verbose          Show every file and every finding
  -V, --version          Print the version
  -h, --help             Show this help

Examples:
  humanlint README.md
  humanlint docs --min-score 80
  humanlint "posts/**/*.md" --checks -typography --verbose
  pbpaste | humanlint -

Exit codes: 0 pass, 1 a file scored below --min-score, 2 usage error.

Every check and threshold:
https://github.com/ombharatiya/humanlint#readme
`;

class UsageError extends Error {}

const VALUE_OPTIONS = new Set(["--min-score", "--fail-on", "--baseline", "--meta", "--checks", "--extra-phrase", "--allow-phrase", "--config", "--threshold"]);

function parseArgs(argv) {
  const o = { paths: [], baseline: [], meta: [], extra: [], allow: [], thresholds: {}, json: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    if (a === "--") {
      // Everything after -- is a path, even if it starts with a dash.
      o.paths.push(...argv.slice(i + 1));
      break;
    }
    let value;
    // Accept --name=value as well as --name value.
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    if (eq !== -1 && VALUE_OPTIONS.has(a.slice(0, eq))) {
      value = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    const need = () => {
      const v = value !== undefined ? value : i + 1 < argv.length ? argv[++i] : undefined;
      if (v === undefined || v === "") throw new UsageError(`${a} needs a value.`);
      return v;
    };
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "-V" || a === "--version") o.version = true;
    else if (a === "--json") o.json = true;
    else if (a === "-v" || a === "--verbose") o.verbose = true;
    else if (a === "--min-score") o.minScore = need();
    else if (a === "--fail-on") o.failOn = need();
    else if (a === "--baseline") o.baseline.push(need());
    else if (a === "--meta") o.meta.push(need());
    else if (a === "--checks") o.checks = need();
    else if (a === "--extra-phrase") o.extra.push(need());
    else if (a === "--allow-phrase") o.allow.push(need());
    else if (a === "--config") o.config = need();
    else if (a === "--threshold") {
      const pair = need();
      const at = pair.indexOf("=");
      if (at <= 0 || at === pair.length - 1) throw new UsageError(`--threshold takes NAME=NUMBER, for example --threshold min-cv=0.45. Got "${pair}".`);
      o.thresholds[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
    } else if (a === "-") o.stdin = true;
    else if (a.startsWith("-")) throw new UsageError(`Unknown option ${a}.`);
    else o.paths.push(a);
  }
  return o;
}

const hasGlobChars = (s) => /[*?[\]{}]/.test(s) || s.startsWith("!");

// Sort paths into files that exist, folders that exist, and globs. A path
// that exists is taken as named, whatever characters it contains.
function classify(paths, cwd) {
  const literals = [];
  const dirs = [];
  const globs = [];
  for (const p of paths) {
    const abs = path.resolve(cwd, p);
    let st = null;
    try {
      st = fs.lstatSync(abs);
    } catch {
      // Not an existing path. It may still be a glob.
    }
    if (st) {
      const r = path.relative(cwd, abs);
      if (r === ".." || r.startsWith(".." + path.sep) || path.isAbsolute(r)) {
        throw new UsageError(`${p} is outside the current folder. humanlint only reads files under the folder you run it in.`);
      }
      const rel = r.split(path.sep).join("/");
      (st.isDirectory() ? dirs : literals).push(rel);
    } else if (hasGlobChars(p)) {
      globs.push(p.replace(/^\.\//, ""));
    } else {
      throw new UsageError(`No such file or folder: ${p}`);
    }
  }
  return { literals, dirs, globs };
}

// Files with one of the extensions under the named folders. Hidden names
// below a folder are skipped, as the default globs skip them.
function filesUnder(cwd, dirs, exts) {
  if (dirs.length === 0) return [];
  const below = (p, d) => (d === "" ? p : p.startsWith(d + "/") ? p.slice(d.length + 1) : null);
  const visible = (p) => dirs.some((d) => {
    const rest = below(p, d);
    return rest !== null && !rest.split("/").some((seg) => seg.startsWith(".") || SKIP_DIRS.has(seg));
  });
  const match = (p) => visible(p) && exts.some((e) => p.endsWith("." + e));
  match.skipDir = (dir) => !(dirs.includes(dir) || visible(dir) || dirs.some((d) => d.startsWith(dir + "/")));
  return walk(cwd, match);
}

// --baseline and --meta go through the same globs as the action's inputs,
// so a folder is turned into a glob for the files inside it.
function asGlobs(paths, cwd, exts, option) {
  const c = classify(paths, cwd);
  for (const d of c.dirs) {
    if (hasGlobChars(d)) throw new UsageError(`${option} cannot take the folder ${d}, because its name has glob characters. Name the files instead.`);
  }
  const fromDirs = c.dirs.flatMap((d) => exts.map((e) => `${d === "" ? "" : d + "/"}**/*.${e}`));
  return [...c.literals, ...fromDirs, ...c.globs].join("\n");
}

// Read standard input, but never more than maxBytes of it.
function readStdin(maxBytes) {
  const chunks = [];
  const buf = Buffer.alloc(65536);
  let total = 0;
  for (;;) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, buf.length, null);
    } catch (e) {
      if (e.code === "EOF") break;
      if (e.code === "EAGAIN") {
        // Nothing to read yet. Wait a moment without spinning.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        continue;
      }
      throw new UsageError("Could not read standard input.");
    }
    if (n === 0) break;
    total += n;
    if (total > maxBytes) throw new UsageError(`Standard input is larger than ${maxBytes} bytes.`);
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function main() {
  const out = (s) => process.stdout.write(s);
  try {
    const o = parseArgs(process.argv.slice(2));
    if (o.help) {
      out(HELP);
      return 0;
    }
    if (o.version) {
      const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
      out(`humanlint ${pkg.version}\n`);
      return 0;
    }
    const cwd = fs.realpathSync(process.cwd());
    const { literals, dirs, globs } = classify(o.paths, cwd);
    const named = o.paths.length > 0 || o.stdin;

    let configText = "";
    if (o.config) {
      try {
        configText = fs.readFileSync(o.config, "utf8");
      } catch {
        throw new UsageError(`Cannot read the --config file ${o.config}.`);
      }
    }
    const baselineGlobs = asGlobs(o.baseline, cwd, ["md", "mdx"], "--baseline");
    const metaGlobs = asGlobs(o.meta, cwd, ["json"], "--meta");
    let config;
    try {
      ({ config } = resolveConfig({
        config: configText,
        files: globs.join("\n"),
        "baseline-files": baselineGlobs,
        "meta-files": metaGlobs,
        "min-score": o.minScore ?? "",
        "fail-on": o.failOn ?? "",
        checks: o.checks ?? "",
        "extra-phrases": o.extra.join("\n"),
        "allow-phrases": o.allow.join("\n"),
        thresholds: Object.keys(o.thresholds).length ? JSON.stringify(o.thresholds) : "",
      }));
    } catch (e) {
      throw new UsageError(e.message.replace(/^Input "([a-z-]+)"/, (_, name) => `"${name}"`));
    }

    // Paths named on the command line replace the default globs. A file or
    // folder named outright is read as is, even when its name has glob
    // characters.
    const walked = named && globs.length === 0 ? [] : selectFiles(cwd, config.files, null).files;
    const targets = [...new Set([...literals, ...filesUnder(cwd, dirs, ["md", "mdx"]), ...walked])].sort();
    const metaTargets = config["meta-files"].length ? selectFiles(cwd, config["meta-files"], null).files : [];
    const baselineTargets = config["baseline-files"].length ? selectFiles(cwd, config["baseline-files"], null).files : [];
    const texts = o.stdin ? [{ file: "<stdin>", text: readStdin(config["max-file-bytes"]) }] : [];

    const audit = runAudit({ workspaceReal: cwd, config, targets, metaTargets, baselineTargets, texts });
    const minScore = config["min-score"];
    const failOn = config["fail-on"];
    const summary = summarize(audit.results, minScore);
    if (o.json) {
      out(JSON.stringify({ summary, minScore, ...audit }, null, 2) + "\n");
    } else {
      out(textReport({ results: audit.results, minScore, failOn, verbose: o.verbose, baseline: audit.baseline }) + "\n");
      for (const n of audit.notes) out(`note: ${logSafe(n)}\n`);
    }
    return !summary.passed && failOn === "error" ? 1 : 0;
  } catch (e) {
    process.stderr.write(`humanlint: ${e instanceof UsageError || (e && e.message) ? e.message : "unexpected error"}\n`);
    if (e instanceof UsageError) process.stderr.write("Run humanlint --help for usage.\n");
    return 2;
  }
}

process.exitCode = main();
