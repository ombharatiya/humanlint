// GitHub Action entry point. Runs directly on the runner's Node, no build.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveConfig, KEYS } from "./config.js";
import { selectFiles, runAudit } from "./audit.js";
import { apiBase, createClient, listPullFiles, upsertStickyComment } from "./github.js";
import { renderMarkdown, annotationLines, summarize, textReport } from "./report.js";
import { cmdData, logSafe } from "./escape.js";

const MAX_OUTPUT_CHARS = 512 * 1024;

export function readInputs(env = process.env) {
  const get = (name) => env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "";
  const inputs = { config: get("config"), "github-token": get("github-token") };
  for (const k of KEYS) inputs[k] = get(k);
  return inputs;
}

function makeIO(env, write) {
  return {
    // Our own report is multi-line. Each line is escaped separately, so a
    // value from the repository still cannot start a workflow command.
    info: (msg) => { for (const line of String(msg).split(/\r?\n/)) write(logSafe(line) + "\n"); },
    raw: (line) => write(line + "\n"),
    warning: (msg) => write(`::warning::${cmdData(msg)}\n`),
    error: (msg) => write(`::error::${cmdData(msg)}\n`),
    mask: (secret) => { if (secret) write(`::add-mask::${cmdData(secret)}\n`); },
    setOutput: (name, value) => {
      const file = env.GITHUB_OUTPUT;
      if (!file) return;
      let delim;
      do { delim = `humanlint_${crypto.randomUUID()}`; } while (value.includes(delim));
      fs.appendFileSync(file, `${name}<<${delim}\n${value}\n${delim}\n`, "utf8");
    },
    summary: (text) => { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text + "\n", "utf8"); },
  };
}

function readEvent(env) {
  const p = env.GITHUB_EVENT_PATH;
  if (!p) return {};
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

/**
 * Run the action. Dependencies are injectable for tests.
 * Returns { exitCode, results, summary, comment }.
 */
export async function run({ env = process.env, write = (s) => process.stdout.write(s), fetchImpl = globalThis.fetch } = {}) {
  const io = makeIO(env, write);
  const inputs = readInputs(env);
  const token = inputs["github-token"].trim();
  io.mask(token);

  let config;
  try {
    ({ config } = resolveConfig(inputs));
  } catch (e) {
    io.error(`humanlint configuration error: ${e.message}`);
    return { exitCode: 1 };
  }

  const workspace = env.GITHUB_WORKSPACE || process.cwd();
  let workspaceReal;
  try {
    workspaceReal = fs.realpathSync(workspace);
  } catch {
    io.error("GITHUB_WORKSPACE does not exist. Run actions/checkout before humanlint.");
    return { exitCode: 1 };
  }

  const event = readEvent(env);
  const pr = event.pull_request && Number.isInteger(event.pull_request.number) ? event.pull_request : null;
  const repo = env.GITHUB_REPOSITORY || "";
  const notes = [];

  let client = null;
  try {
    client = createClient({ token, base: apiBase(env), fetchImpl });
  } catch (e) {
    io.warning(`GitHub API disabled: ${e.message}`);
  }

  let changed = null;
  if (config["changed-only"]) {
    if (pr && client) {
      try {
        changed = await listPullFiles(client, repo, pr.number);
      } catch (e) {
        io.warning(`Could not list the pull request's files (${e.message}). Auditing every matching file instead.`);
        notes.push("Could not list changed files, so every matching file was audited.");
      }
    } else if (!pr) {
      io.info("Not a pull_request event: auditing every matching file.");
    }
  }

  let targets;
  let metaTargets;
  let baselineTargets;
  try {
    targets = selectFiles(workspaceReal, config.files, changed);
    metaTargets = config["meta-files"].length ? selectFiles(workspaceReal, config["meta-files"], changed) : [];
    baselineTargets = config["baseline-files"].length ? selectFiles(workspaceReal, config["baseline-files"], null) : [];
  } catch (e) {
    io.error(`humanlint: ${e.message}`);
    return { exitCode: 1 };
  }

  const audit = runAudit({ workspaceReal, config, targets, metaTargets, baselineTargets });
  const allNotes = [...notes, ...audit.notes];
  const minScore = config["min-score"];
  const summary = summarize(audit.results, minScore);

  io.info(textReport({ results: audit.results, minScore, verbose: true, baseline: audit.baseline }));
  for (const n of allNotes) io.info(n);

  if (config.annotations) {
    for (const line of annotationLines({ results: audit.results, minScore })) io.raw(line);
  }

  io.summary(renderMarkdown({ results: audit.results, summary, minScore, failOn: config["fail-on"], baseline: audit.baseline, notes: allNotes, key: config["comment-key"], sticky: false }));

  let comment = { action: "skipped", reason: "comment is off" };
  if (config.comment === "sticky") {
    if (!pr) {
      comment = { action: "skipped", reason: "not a pull request" };
    } else if (!client || !token) {
      comment = { action: "skipped", reason: "no token" };
    } else {
      const isFork = pr.head && pr.base && pr.head.repo && pr.base.repo && pr.head.repo.full_name !== pr.base.repo.full_name;
      const body = renderMarkdown({ results: audit.results, summary, minScore, failOn: config["fail-on"], baseline: audit.baseline, notes: allNotes, key: config["comment-key"] });
      try {
        comment = await upsertStickyComment(client, { repo, number: pr.number, key: config["comment-key"], body, createIfMissing: audit.results.length > 0 });
        io.info(`PR comment ${comment.action}.`);
      } catch (e) {
        const readOnly = e.status === 403 || e.status === 404 || (e.status === 401 && isFork);
        comment = { action: "skipped", reason: readOnly ? "token cannot write to this pull request" : e.message };
        io.warning(readOnly
          ? `Skipped the PR comment: the token is read-only here${isFork ? " (pull request from a fork)" : ""}. The job summary and annotations still have the full report.`
          : `Could not write the PR comment: ${e.message}`);
      }
    }
  }

  let reportJson = JSON.stringify({ summary, minScore, results: audit.results, duplicates: audit.duplicates, baseline: audit.baseline, notes: allNotes });
  if (reportJson.length > MAX_OUTPUT_CHARS) {
    reportJson = JSON.stringify({ summary, minScore, truncated: true, results: audit.results.map(({ findings, headings, ...r }) => ({ ...r, findings: findings.slice(0, 20) })) });
    if (reportJson.length > MAX_OUTPUT_CHARS) reportJson = JSON.stringify({ summary, minScore, truncated: true });
  }
  io.setOutput("score", String(summary.lowest));
  io.setOutput("average-score", String(summary.average));
  io.setOutput("passed", String(summary.passed));
  io.setOutput("report-json", reportJson);

  let exitCode = 0;
  if (!summary.passed && config["fail-on"] === "error") {
    io.error(`humanlint: ${summary.failing} file(s) scored below ${minScore}.`);
    exitCode = 1;
  }
  return { exitCode, results: audit.results, summary, comment };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
const isEntry = isMainModule();
if (isEntry) {
  run().then(
    (r) => { process.exitCode = r.exitCode; },
    (e) => {
      process.stdout.write(`::error::${cmdData(`humanlint failed: ${e && e.message ? e.message : "unknown error"}`)}\n`);
      process.exitCode = 1;
    },
  );
}
