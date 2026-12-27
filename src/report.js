// Rendering: PR comment / job summary Markdown, annotations, and text output.

import { md, cmdData, cmdProp, logSafe } from "./escape.js";
import { markerFor } from "./github.js";

// GitHub rejects comment bodies over 65536 characters. Stay well below.
export const MAX_COMMENT_CHARS = 60000;
const MAX_FINDINGS_PER_FILE = 10;
const MAX_ANNOTATIONS = 50;

const STATUS = { pass: "Pass", fail: "Below threshold" };

export function summarize(results, minScore) {
  const failing = results.filter((r) => r.score < minScore);
  const lowest = results.length ? Math.min(...results.map((r) => r.score)) : 100;
  const average = results.length ? Math.round((results.reduce((s, r) => s + r.score, 0) / results.length) * 10) / 10 : 100;
  return { lowest, average, failing: failing.length, passed: failing.length === 0, files: results.length };
}

/**
 * Build the Markdown body. Every value that came from the repository goes
 * through md(). Numbers and our own fixed strings are safe as is.
 */
export function renderMarkdown({ results, summary, minScore, failOn, baseline, notes = [], key, sticky = true }) {
  const parts = [];
  const push = (s) => parts.push(s);
  if (sticky) push(markerFor(key));
  push("## humanlint");
  push("");
  if (results.length === 0) {
    push("No matching prose files in this change.");
  } else {
    const verdict = summary.passed
      ? `All ${summary.files} file(s) scored at or above ${minScore}.`
      : `${summary.failing} of ${summary.files} file(s) scored below ${minScore}.${failOn === "never" ? " This run is set to report only." : ""}`;
    push(`**${summary.passed ? "Passed" : "Failed"}.** ${verdict} Lowest score ${summary.lowest}, average ${summary.average}.`);
    push("");
    push("| File | Score | Grade | Words | Status |");
    push("|---|---:|---|---:|---|");
    for (const r of results) {
      push(`| ${md(r.file, 120)} | ${r.score} | ${r.grade} | ${r.metrics.words ?? "-"} | ${r.score < minScore ? STATUS.fail : STATUS.pass} |`);
    }
  }
  if (baseline && baseline.files > 0) {
    push("");
    const keys = Object.keys(baseline.applied);
    push(`Calibrated against ${baseline.files} baseline file(s).${keys.length ? " Thresholds taken from the baseline: " + keys.map((k) => `${k}=${baseline.applied[k]}`).join(", ") + "." : ""}`);
  }
  for (const n of notes) {
    push("");
    push(`> ${md(n, 300)}`);
  }

  const head = parts.join("\n");
  const details = [];
  for (const r of results) {
    if (r.findings.length === 0 && r.deductions.length === 0) continue;
    const lines = [];
    lines.push("");
    lines.push(`<details${r.score < minScore ? " open" : ""}><summary>${md(r.file, 120)}: ${r.score}</summary>`);
    lines.push("");
    for (const d of r.deductions) lines.push(`- ${d.pts} points: ${md(d.reason, 200)}`);
    if (r.findings.length) {
      lines.push("");
      lines.push("| Line | Check | Finding |");
      lines.push("|---:|---|---|");
      for (const f of r.findings.slice(0, MAX_FINDINGS_PER_FILE)) {
        lines.push(`| ${f.line} | ${f.check} | ${md(f.message, 160)} ${md(f.hint, 160)} |`);
      }
      if (r.findings.length > MAX_FINDINGS_PER_FILE) lines.push(`\n${r.findings.length - MAX_FINDINGS_PER_FILE} more finding(s) in the job summary and annotations.`);
    }
    lines.push("");
    lines.push("</details>");
    details.push(lines.join("\n"));
  }

  const footer = "\n\n<sub>Scores run from 0 to 100. See the humanlint README for how each check works.</sub>";
  let body = head;
  let omitted = 0;
  for (const d of details) {
    if (body.length + d.length + footer.length + 200 > MAX_COMMENT_CHARS) { omitted++; continue; }
    body += "\n" + d;
  }
  if (omitted) body += `\n\nDetails for ${omitted} file(s) left out to keep this comment under GitHub's size limit. See the job summary.`;
  body += footer;
  if (body.length > MAX_COMMENT_CHARS) body = body.slice(0, MAX_COMMENT_CHARS);
  return body;
}

export function annotationLines({ results, minScore, workspaceRel = (f) => f }) {
  const out = [];
  for (const r of results) {
    const file = cmdProp(workspaceRel(r.file));
    if (r.score < minScore) {
      out.push(`::error file=${file},line=1,title=${cmdProp(`humanlint score ${r.score} is below ${minScore}`)}::${cmdData(r.deductions.map((d) => d.reason).join("; ") || "Below threshold")}`);
    }
  }
  let n = 0;
  for (const r of results) {
    for (const f of r.findings) {
      if (++n > MAX_ANNOTATIONS) break;
      out.push(`::warning file=${cmdProp(workspaceRel(r.file))},line=${Number(f.line) || 1},title=${cmdProp(`humanlint ${f.check}`)}::${cmdData(`${f.message} ${f.hint}`)}`);
    }
  }
  return out;
}

export function textReport({ results, minScore, verbose, baseline }) {
  const lines = [];
  if (baseline && baseline.files > 0) {
    lines.push(`Baseline: ${baseline.files} file(s). Calibrated thresholds: ${Object.entries(baseline.applied).map(([k, v]) => `${k}=${v}`).join(", ") || "none"}`);
    lines.push("");
  }
  const header = "File".padEnd(50) + "Score".padStart(6) + "  Grade".padEnd(9) + "Words".padStart(7) + "Mean".padStart(6) + "CV".padStart(6) + "Short%".padStart(8);
  lines.push(header);
  lines.push("-".repeat(header.length));
  for (const r of results) {
    const m = r.metrics;
    const name = r.file.length > 48 ? "..." + r.file.slice(-45) : r.file;
    lines.push(
      logSafe(name).padEnd(50) +
        String(r.score).padStart(6) +
        ("  " + r.grade).padEnd(9) +
        String(m.words ?? "-").padStart(7) +
        String(m.meanSentenceLen ?? "-").padStart(6) +
        (m.burstinessCV !== undefined ? m.burstinessCV.toFixed(2) : "-").padStart(6) +
        (m.shortSentencePct !== undefined ? m.shortSentencePct + "%" : "-").padStart(8),
    );
  }
  const s = summarize(results, minScore);
  lines.push("");
  lines.push(results.length ? `${s.passed ? "PASS" : "FAIL"}: lowest ${s.lowest}, average ${s.average}, ${s.failing} below ${minScore}` : "No files matched.");
  if (verbose) {
    for (const r of results) {
      if (!r.findings.length && !r.deductions.length) continue;
      lines.push("");
      lines.push(`--- ${logSafe(r.file)} (${r.score}) ---`);
      if (r.error) lines.push(`  ${logSafe(r.error)}`);
      for (const d of r.deductions) lines.push(`  [-${d.pts}] ${logSafe(d.reason)}`);
      for (const f of r.findings) lines.push(`  L${f.line} [${f.check}] ${logSafe(f.message)} ${logSafe(f.hint)}`);
    }
  }
  return lines.join("\n");
}
