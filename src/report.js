// Rendering: PR comment / job summary Markdown, annotations, and text output.

import { md, mdLine, cmdData, cmdProp, logSafe, plainText, urlPath } from "./escape.js";
import { markerFor } from "./github.js";
import { groupFindings, plural } from "./format.js";

// GitHub rejects comment bodies over 65536 characters. Stay well below.
export const MAX_COMMENT_CHARS = 60000;
// A step's job summary may be 1 MiB. Stay well below that too.
export const MAX_SUMMARY_CHARS = 400000;
// GitHub shows ten annotations of each level per step and drops the rest.
export const MAX_ANNOTATIONS_PER_LEVEL = 10;

export const DOCS_URL = "https://github.com/ombharatiya/humanlint#how-scoring-works";

const byScore = (a, b) => a.score - b.score || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);

export function summarize(results, minScore) {
  const failing = results.filter((r) => r.score < minScore);
  const lowest = results.length ? Math.min(...results.map((r) => r.score)) : 100;
  const average = results.length ? Math.round((results.reduce((s, r) => s + r.score, 0) / results.length) * 10) / 10 : 100;
  return { lowest, average, failing: failing.length, passed: failing.length === 0, files: results.length };
}

/** One sentence that says how the run went. Shared by every output. */
export function verdict(summary, minScore, failOn = "error") {
  if (summary.files === 0) return "No matching prose files.";
  if (summary.passed) {
    return summary.files === 1
      ? `The file scored ${summary.lowest}. The minimum is ${minScore}.`
      : `All ${summary.files} files scored ${minScore} or higher. Lowest ${summary.lowest}, average ${summary.average}.`;
  }
  const only = failOn === "never" ? " This run only reports, so the check still passes." : "";
  if (summary.files === 1) return `The file scored ${summary.lowest}, below the minimum of ${minScore}.${only}`;
  return `${summary.failing} of ${summary.files} files scored below ${minScore}. Lowest ${summary.lowest}, average ${summary.average}.${only}`;
}

/**
 * Link builders for a report, or null when the inputs are not trustworthy
 * enough to build a URL from. Everything is validated here, and paths are
 * percent-encoded, so no value from the repository can change where a link
 * goes or break out of it.
 */
export function makeLinks({ serverUrl, repo, sha, runId } = {}) {
  let origin = null;
  try {
    const u = new URL(serverUrl);
    if (u.protocol === "https:" && !u.username && !u.password) origin = u.origin;
  } catch {
    // No links.
  }
  if (!origin || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || "")) return null;
  const base = `${origin}/${repo}`;
  const hasSha = typeof sha === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha);
  return {
    // ?plain=1 shows the source, where line anchors work for Markdown files.
    file: hasSha ? (path, lines) => `${base}/blob/${sha}/${urlPath(path)}${lines ? `?plain=1#L${String(lines).replace("-", "-L")}` : ""}` : null,
    run: /^\d+$/.test(String(runId ?? "")) ? `${base}/actions/runs/${runId}` : null,
  };
}

function detailsBlock(r, { minScore, links, maxRows, runLink }) {
  const lines = [];
  lines.push("");
  lines.push(`<details${r.score < minScore ? " open" : ""}><summary>${md(r.file, 120)}: ${r.score}</summary>`);
  if (r.deductions.length) {
    lines.push("");
    lines.push("| Cost | Check | Why |");
    lines.push("|---:|---|---|");
    for (const d of r.deductions) {
      lines.push(`| ${d.pts} | ${d.check} | ${md(d.reason, 240)}${d.threshold ? ` Threshold \`${d.threshold}\`.` : ""} |`);
    }
  }
  const rows = groupFindings(r.findings);
  if (rows.length) {
    lines.push("");
    lines.push("| Line | Check | Finding |");
    lines.push("|---:|---|---|");
    for (const row of rows.slice(0, maxRows)) {
      const where = links && links.file ? `[${row.lines}](${links.file(r.file, row.lines)})` : row.lines;
      lines.push(`| ${where} | ${row.check} | ${md(row.text, 300)} ${md(row.hint, 160)} |`);
    }
    if (rows.length > maxRows) {
      lines.push("");
      lines.push(`${plural(rows.length - maxRows, "more row")} in the ${runLink}.`);
    }
    if (r.findingsOmitted) {
      lines.push("");
      lines.push(`${plural(r.findingsOmitted, "more finding")} further down the file ${r.findingsOmitted === 1 ? "is" : "are"} not listed.`);
    }
  }
  lines.push("");
  lines.push("</details>");
  return lines.join("\n");
}

/**
 * Build the Markdown body for the PR comment or the job summary. Every
 * value that came from the repository goes through md(). Numbers, our own
 * fixed strings, and URLs from makeLinks() are safe as is.
 */
export function renderMarkdown({ results, summary, minScore, failOn, baseline, notes = [], key, sticky = true, links = null, maxChars = MAX_COMMENT_CHARS, maxRows = 10 }) {
  const head = [];
  if (sticky) head.push(markerFor(key));
  head.push("## humanlint");
  head.push("");
  const runLink = sticky && links && links.run ? `[job summary](${links.run})` : sticky ? "job summary" : "job log";
  const footer = `\n\n<sub>Scores run from 0 to 100. [How the checks work](${DOCS_URL})</sub>`;

  const sorted = [...results].sort(byScore);
  if (results.length === 0) {
    head.push("No matching prose files in this change.");
  } else {
    head.push(`**${summary.passed ? "Passed" : "Failed"}.** ${verdict(summary, minScore, failOn)}`);
    head.push("");
    head.push("| File | Score | Grade | Words | Result |");
    head.push("|---|---:|---|---:|---|");
    // Worst files first. If the table alone would crowd out everything
    // else, the rest are counted instead of listed.
    const budget = Math.floor(maxChars * 0.4);
    let used = 0;
    let shown = 0;
    for (const r of sorted) {
      const name = links && links.file ? `[${md(r.file, 120)}](${links.file(r.file)})` : md(r.file, 120);
      const row = `| ${name} | ${r.score} | ${r.grade} | ${r.metrics.words ?? "-"} | ${r.score < minScore ? `Below ${minScore}` : "Pass"} |`;
      if (used + row.length > budget) break;
      head.push(row);
      used += row.length + 1;
      shown++;
    }
    if (shown < sorted.length) {
      const rest = sorted.slice(shown);
      const below = rest.filter((r) => r.score < minScore).length;
      head.push("");
      head.push(`${plural(rest.length, "more file")} not listed${below ? `, ${below} of them below ${minScore}` : ", all of them passing"}. The ${runLink} has the rest.`);
    }
  }
  if (baseline && baseline.files > 0) {
    head.push("");
    const keys = Object.keys(baseline.applied);
    head.push(`Calibrated against ${plural(baseline.files, "baseline file")}.${keys.length ? " Thresholds taken from the baseline: " + keys.map((k) => `\`${k}\` ${baseline.applied[k]}`).join(", ") + "." : ""}`);
  }
  for (const n of notes) {
    head.push("");
    head.push(`> ${mdLine(n, 400)}`);
  }

  let body = head.join("\n");
  let omitted = 0;
  for (const r of sorted) {
    if (r.findings.length === 0 && r.deductions.length === 0) continue;
    const block = detailsBlock(r, { minScore, links, maxRows, runLink });
    if (body.length + block.length + footer.length + 200 > maxChars) {
      omitted++;
      continue;
    }
    body += "\n" + block;
  }
  if (omitted) body += `\n\nDetails for ${plural(omitted, "file")} left out to stay under GitHub's size limit. The ${runLink} has them.`;
  body += footer;
  // Cutting Markdown mid-way can leave a tag open. If the notes alone are
  // too long, fall back to the one line that always fits.
  if (body.length > maxChars) {
    body = [sticky ? markerFor(key) : "", "## humanlint", "", `**${summary.passed ? "Passed" : "Failed"}.** ${verdict(summary, minScore, failOn)}`, "", `The full report is too large to show here. See the ${runLink}.`].join("\n") + footer;
  }
  return body;
}

// Rows that introduce a check come first, so ten annotations cover as many
// kinds of finding as possible.
function annotationRows(r) {
  const rows = groupFindings(r.findings);
  const seen = new Set();
  const first = [];
  const rest = [];
  for (const row of rows) {
    if (seen.has(row.check)) rest.push(row);
    else {
      seen.add(row.check);
      first.push(row);
    }
  }
  return [...first, ...rest];
}

/**
 * Workflow commands for inline annotations. GitHub keeps ten per level per
 * step, so the lines are chosen, not dumped: one summary for each file below
 * the minimum, then findings taken in turn from each file, worst file first.
 * Findings in a failing file are warnings. Findings in a passing file are
 * notices.
 */
export function annotationLines({ results, minScore, failOn = "error" }) {
  const out = [];
  const left = { error: MAX_ANNOTATIONS_PER_LEVEL, warning: MAX_ANNOTATIONS_PER_LEVEL, notice: MAX_ANNOTATIONS_PER_LEVEL };
  const sorted = [...results].sort(byScore);
  const failing = sorted.filter((r) => r.score < minScore);
  const passing = sorted.filter((r) => r.score >= minScore);

  const level = failOn === "never" ? "warning" : "error";
  for (const r of failing) {
    if (left[level] <= 0) break;
    left[level]--;
    const why = r.deductions.map((d) => plainText(d.reason)).join("; ") || "Below the minimum.";
    out.push(`::${level} file=${cmdProp(plainText(r.file))},line=1,title=${cmdProp(`humanlint: ${r.score}, minimum ${minScore}`)}::${cmdData(why)}`);
  }

  const emit = (files, lvl) => {
    const queues = files.map((r) => ({ file: r.file, rows: annotationRows(r) }));
    for (let i = 0; left[lvl] > 0 && queues.some((q) => q.rows.length > i); i++) {
      for (const q of queues) {
        if (left[lvl] <= 0) break;
        const row = q.rows[i];
        if (!row) continue;
        left[lvl]--;
        const f = row.findings[0];
        let where = `line=${Number(row.line) || 1}`;
        if (row.endLine > row.line) where += `,endLine=${row.endLine}`;
        else if (row.count === 1 && f.column && f.endLine === f.line) where += `,col=${f.column},endColumn=${f.endColumn}`;
        out.push(`::${lvl} file=${cmdProp(plainText(q.file))},${where},title=${cmdProp(`humanlint: ${row.check}`)}::${cmdData(plainText(`${row.text} ${row.hint}`.trim()))}`);
      }
    }
  };
  emit(failing, "warning");
  emit(passing, "notice");
  return out;
}

function metricsLine(m) {
  if (m.sentences === undefined) return m.strings !== undefined ? `${plural(m.strings, "string")} checked` : "";
  const size = `${plural(m.words, "word")}, ${plural(m.sentences, "sentence")}`;
  if (!m.rhythmApplied) return `${size}. Too few sentences for the rhythm check.`;
  return `${size}, ${m.meanSentenceLen} words per sentence on average, variation ${m.burstinessCV.toFixed(2)}, ${m.shortSentencePct}% short`;
}

/**
 * Plain text report for the terminal and the job log.
 *
 * Without `verbose`, files that pass show as one table row each and files
 * below the minimum get their reasons and the first findings. With
 * `verbose`, every file gets its numbers and every finding.
 */
export function textReport({ results, minScore, failOn = "error", verbose = false, baseline, maxRows = 10 }) {
  const lines = [];
  const sorted = [...results].sort(byScore);
  if (baseline && baseline.files > 0) {
    lines.push(`Baseline: ${plural(baseline.files, "file")}. Thresholds from it: ${Object.entries(baseline.applied).map(([k, v]) => `${k}=${v}`).join(", ") || "none"}`);
    lines.push("");
  }
  const s = summarize(results, minScore);
  if (results.length === 0) {
    lines.push("No files matched.");
    return lines.join("\n");
  }
  const width = Math.min(60, Math.max(4, ...sorted.map((r) => r.file.length)));
  const header = "File".padEnd(width) + "  Score  Grade   " + "Words".padStart(6);
  lines.push(header);
  lines.push("-".repeat(header.length));
  for (const r of sorted) {
    const name = r.file.length > width ? "..." + r.file.slice(-(width - 3)) : r.file;
    lines.push(logSafe(name).padEnd(width) + "  " + String(r.score).padStart(5) + "  " + r.grade.padEnd(8) + String(r.metrics.words ?? "-").padStart(6));
  }
  lines.push("");
  lines.push(`${s.passed ? "PASS" : "FAIL"}: ${verdict(s, minScore, failOn)}`);

  for (const r of sorted) {
    const failing = r.score < minScore;
    if (!verbose && !failing) continue;
    if (!r.findings.length && !r.deductions.length && !r.error && !verbose) continue;
    lines.push("");
    lines.push(`${logSafe(r.file)}: ${r.score} (${r.grade})`);
    if (r.error) lines.push(`  ${logSafe(r.error)}`);
    const numbers = metricsLine(r.metrics);
    if (verbose && numbers) lines.push(`  ${numbers}`);
    for (const d of r.deductions) lines.push(`  ${("-" + d.pts).padEnd(7)}${d.check.padEnd(13)}${logSafe(d.reason)}`);
    const rows = groupFindings(r.findings);
    for (const row of verbose ? rows : rows.slice(0, maxRows)) {
      lines.push(`  ${("L" + row.lines).padEnd(7)}${row.check.padEnd(13)}${logSafe(`${row.text} ${row.hint}`.trim())}`);
    }
    if (!verbose && rows.length > maxRows) lines.push(`  ... ${plural(rows.length - maxRows, "more row")}. Run with --verbose to see them.`);
    if (r.findingsOmitted) lines.push(`  ... ${plural(r.findingsOmitted, "more finding")} further down the file not listed.`);
  }
  return lines.join("\n");
}
