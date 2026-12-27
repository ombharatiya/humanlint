#!/usr/bin/env node
// Local CLI. Same engine and defaults as the action.

import fs from "node:fs";
import path from "node:path";
import { resolveConfig } from "../src/config.js";
import { selectFiles, runAudit } from "../src/audit.js";
import { summarize, textReport } from "../src/report.js";

const HELP = `Usage: humanlint [options] [globs or files...]

Scores Markdown prose from 0 to 100. Files are resolved inside the current
directory. With no paths, the default globs (**/*.md, **/*.mdx) are used.

Options:
  --min-score N         Exit 1 when any file scores below N (default 70)
  --fail-on error|never Whether a low score fails the run (default error)
  --baseline GLOB       Reference writing to calibrate thresholds (repeatable)
  --meta GLOB           JSON files to check for typography and filler (repeatable)
  --checks LIST         Comma list, for example "-typography" or "lexical,rhythm"
  --extra-phrase TEXT   Extra filler phrase to flag (repeatable)
  --allow-phrase TEXT   Built-in phrase to stop flagging (repeatable)
  --threshold K=V       Override one threshold (repeatable)
  --config FILE         YAML or JSON file with the same keys as the action inputs
  --json                Print the full report as JSON
  -v, --verbose         Print every finding
  -h, --help            Show this help
`;

function parseArgs(argv) {
  const o = { files: [], baseline: [], meta: [], extra: [], allow: [], thresholds: {}, json: false, verbose: false };
  const need = (i) => {
    if (i >= argv.length) throw new Error(`${argv[i - 1]} needs a value.`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--json") o.json = true;
    else if (a === "-v" || a === "--verbose") o.verbose = true;
    else if (a === "--min-score") o.minScore = need(++i);
    else if (a === "--fail-on") o.failOn = need(++i);
    else if (a === "--baseline") o.baseline.push(need(++i));
    else if (a === "--meta") o.meta.push(need(++i));
    else if (a === "--checks") o.checks = need(++i);
    else if (a === "--extra-phrase") o.extra.push(need(++i));
    else if (a === "--allow-phrase") o.allow.push(need(++i));
    else if (a === "--config") o.config = need(++i);
    else if (a === "--threshold") {
      const [k, v] = need(++i).split("=");
      o.thresholds[k] = v;
    } else if (a.startsWith("-")) throw new Error(`Unknown option ${a}. Try --help.`);
    else o.files.push(a);
  }
  return o;
}

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(e.message + "\n");
    return 2;
  }
  if (o.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const cwd = fs.realpathSync(process.cwd());
  const rel = (p) => {
    // Accept ./a.md and absolute paths under cwd; keep globs as they are.
    const abs = path.resolve(cwd, p);
    if (fs.existsSync(abs)) {
      const r = path.relative(cwd, abs);
      if (r.startsWith("..") || path.isAbsolute(r)) throw new Error(`${p} is outside the current directory.`);
      return r.split(path.sep).join("/");
    }
    return p.replace(/^\.\//, "");
  };
  let config;
  try {
    const inputs = {
      config: o.config ? fs.readFileSync(o.config, "utf8") : "",
      files: o.files.map(rel).join("\n"),
      "baseline-files": o.baseline.map(rel).join("\n"),
      "meta-files": o.meta.map(rel).join("\n"),
      "min-score": o.minScore ?? "",
      "fail-on": o.failOn ?? "",
      checks: o.checks ?? "",
      "extra-phrases": o.extra.join("\n"),
      "allow-phrases": o.allow.join("\n"),
      thresholds: Object.keys(o.thresholds).length ? JSON.stringify(o.thresholds) : "",
    };
    ({ config } = resolveConfig(inputs));
    const targets = selectFiles(cwd, config.files, null);
    const metaTargets = config["meta-files"].length ? selectFiles(cwd, config["meta-files"], null) : [];
    const baselineTargets = config["baseline-files"].length ? selectFiles(cwd, config["baseline-files"], null) : [];
    const audit = runAudit({ workspaceReal: cwd, config, targets, metaTargets, baselineTargets });
    const summary = summarize(audit.results, config["min-score"]);
    if (o.json) {
      process.stdout.write(JSON.stringify({ summary, minScore: config["min-score"], ...audit }, null, 2) + "\n");
    } else {
      process.stdout.write(textReport({ results: audit.results, minScore: config["min-score"], verbose: o.verbose, baseline: audit.baseline }) + "\n");
      for (const n of audit.notes) process.stdout.write(n + "\n");
    }
    return !summary.passed && config["fail-on"] === "error" ? 1 : 0;
  } catch (e) {
    process.stderr.write(`humanlint: ${e.message}\n`);
    return 2;
  }
}

process.exitCode = main();
