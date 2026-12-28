// GitHub Action entry point. Runs directly on the runner's Node, no build.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveConfig, KEYS } from "./config.js";
import { selectFiles, runAudit } from "./audit.js";
import { apiBase, graphqlUrl, createClient, listPullFiles, upsertStickyComment, MAX_PULL_FILES } from "./github.js";
import { renderMarkdown, annotationLines, summarize, textReport, verdict, makeLinks, MAX_SUMMARY_CHARS } from "./report.js";
import { cmdData, logSafe, plainText } from "./escape.js";
import { plural } from "./format.js";

// All outputs of a job share 1 MB, measured in UTF-16. This leaves room.
const MAX_OUTPUT_CHARS = 250000;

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
    warning: (msg) => write(`::warning::${cmdData(plainText(msg))}\n`),
    error: (msg) => write(`::error::${cmdData(plainText(msg))}\n`),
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

// The full report, shrunk in steps until it fits in a step output.
function reportJson({ summary, minScore, audit, notes }) {
  let text;
  // Do not build a string that cannot fit: a finding is about 300 characters.
  const findings = audit.results.reduce((n, r) => n + r.findings.length, 0);
  if (findings * 300 <= MAX_OUTPUT_CHARS * 2) {
    text = JSON.stringify({ summary, minScore, results: audit.results, duplicates: audit.duplicates, baseline: audit.baseline, thresholds: audit.thresholds, notes });
    if (text.length <= MAX_OUTPUT_CHARS) return text;
  }
  const trimmed = audit.results.map(({ findings, headings, ...r }) => ({ ...r, findings: findings.slice(0, 20).map(({ ranges, ...f }) => f) }));
  text = JSON.stringify({ summary, minScore, truncated: true, results: trimmed, notes });
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  text = JSON.stringify({ summary, minScore, truncated: true, results: audit.results.map(({ file, kind, score, grade }) => ({ file, kind, score, grade })) });
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return JSON.stringify({ summary, minScore, truncated: true });
}

/**
 * Run the action. Dependencies are injectable for tests.
 * Returns { exitCode, results, summary, comment }.
 */
export async function run({ env = process.env, write = (s) => process.stdout.write(s), fetchImpl = globalThis.fetch, sleep } = {}) {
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

  if (env.GITHUB_EVENT_NAME === "pull_request_target") {
    io.warning("humanlint is running under pull_request_target. That trigger gives a write token and secrets to the job. Use pull_request instead, and never check out the pull request head under pull_request_target.");
  }

  let client = null;
  try {
    const base = apiBase(env);
    client = createClient({ token, base, graphql: graphqlUrl(env, base), fetchImpl, ...(sleep ? { sleep } : {}) });
  } catch (e) {
    io.warning(`GitHub API disabled: ${e.message}`);
  }

  let changed = null;
  if (config["changed-only"]) {
    if (pr && client) {
      try {
        const list = await listPullFiles(client, repo, pr.number);
        changed = list.names;
        if (list.truncated) notes.push(`This pull request changes ${MAX_PULL_FILES} files or more. GitHub lists only the first ${MAX_PULL_FILES}, so later files were not audited.`);
      } catch (e) {
        io.warning(`Could not list the pull request's files (${e.message}). Auditing every matching file instead.`);
        notes.push("Could not list the files this pull request changes, so every matching file was audited.");
      }
    } else if (!pr) {
      io.info("Not a pull_request event: auditing every matching file.");
    }
  }

  let targets;
  let metaTargets;
  let baselineTargets;
  try {
    const main = selectFiles(workspaceReal, config.files, changed);
    const meta = config["meta-files"].length ? selectFiles(workspaceReal, config["meta-files"], changed) : { files: [], missing: [] };
    targets = main.files;
    metaTargets = meta.files;
    baselineTargets = config["baseline-files"].length ? selectFiles(workspaceReal, config["baseline-files"], null).files : [];
    const missing = [...main.missing, ...meta.missing];
    if (missing.length > 0) {
      // The pull request changed these, but the workspace does not have
      // them. Passing quietly here would be a false all-clear.
      notes.push(`${plural(missing.length, "changed file")} could not be found in the workspace, starting with ${missing[0]}. Check that actions/checkout runs first and checks out the pull request at the workspace root.`);
    }
  } catch (e) {
    io.error(`humanlint: ${e.message}`);
    return { exitCode: 1 };
  }

  const audit = runAudit({ workspaceReal, config, targets, metaTargets, baselineTargets });
  const allNotes = [...notes, ...audit.notes];
  const minScore = config["min-score"];
  const failOn = config["fail-on"];
  const summary = summarize(audit.results, minScore);

  io.info(textReport({ results: audit.results, minScore, failOn, verbose: true, baseline: audit.baseline }));
  // Every note means something was skipped or not as configured.
  for (const n of allNotes) io.warning(n);

  const annotated = config.annotations ? annotationLines({ results: audit.results, minScore, failOn }) : [];
  for (const line of annotated) io.raw(line);

  const sha = pr && pr.head && typeof pr.head.sha === "string" ? pr.head.sha : env.GITHUB_SHA;
  const links = makeLinks({ serverUrl: env.GITHUB_SERVER_URL, repo, sha, runId: env.GITHUB_RUN_ID });
  const shared = { results: audit.results, summary, minScore, failOn, baseline: audit.baseline, notes: allNotes, key: config["comment-key"], links };

  io.summary(renderMarkdown({ ...shared, sticky: false, maxChars: MAX_SUMMARY_CHARS, maxRows: 200 }));

  let comment = { action: "skipped", reason: "comment is off" };
  if (config.comment === "sticky") {
    if (!pr) {
      comment = { action: "skipped", reason: "not a pull request" };
    } else if (!client || !token) {
      comment = { action: "skipped", reason: "no token" };
    } else {
      const isFork = pr.head && pr.base && pr.head.repo && pr.base.repo && pr.head.repo.full_name !== pr.base.repo.full_name;
      try {
        comment = await upsertStickyComment(client, { repo, number: pr.number, key: config["comment-key"], body: renderMarkdown(shared), createIfMissing: audit.results.length > 0 });
        if (comment.warn) io.warning(`Skipped the PR comment this time: ${comment.reason}. The job summary has the full report.`);
        else io.info(`PR comment ${comment.action}.`);
      } catch (e) {
        const readOnly = e.status === 403 || e.status === 404 || (e.status === 401 && isFork);
        comment = { action: "skipped", reason: readOnly ? "token cannot write to this pull request" : e.message };
        io.warning(readOnly
          ? `Skipped the PR comment: the token is read-only here${isFork ? " (pull request from a fork)" : ""}. The job summary and annotations still have the full report.`
          : `Could not write the PR comment: ${e.message}`);
      }
    }
  }

  io.setOutput("score", String(summary.lowest));
  io.setOutput("average-score", String(summary.average));
  io.setOutput("passed", String(summary.passed));
  io.setOutput("report-json", reportJson({ summary, minScore, audit, notes: allNotes }));

  let exitCode = 0;
  if (!summary.passed && failOn === "error") {
    // The per-file annotations already say why. Without them, say it here.
    const message = `humanlint: ${verdict(summary, minScore, failOn)}`;
    if (annotated.some((l) => l.startsWith("::error "))) io.info(message);
    else io.error(message);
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
