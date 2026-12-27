// Ties discovery, reading, and scoring together. Shared by the action and
// the CLI. Files are only ever read as UTF-8 text.

import fs from "node:fs";
import { analyzeText, analyzeJson, applyRepetition, calibrate, DEFAULT_THRESHOLDS } from "./engine.js";
import { buildLexicon } from "./patterns.js";
import { compileGlobs, confinedFile, walk } from "./glob.js";

export function readCapped(abs, maxBytes) {
  const st = fs.statSync(abs);
  if (st.size > maxBytes) return { skipped: `larger than ${maxBytes} bytes` };
  const buf = fs.readFileSync(abs);
  if (buf.includes(0)) return { skipped: "looks binary" };
  return { text: buf.toString("utf8") };
}

/**
 * Select files to audit.
 * candidates: optional list of relative paths (for example the PR's changed
 * files). When omitted the whole workspace is walked.
 */
export function selectFiles(workspaceReal, globs, candidates) {
  const match = compileGlobs(globs);
  if (!candidates) return walk(workspaceReal, match);
  const out = [];
  for (const rel of candidates) {
    if (!match(rel)) continue;
    if (confinedFile(workspaceReal, rel)) out.push(rel);
  }
  return [...new Set(out)].sort();
}

export function runAudit({ workspaceReal, config, targets, metaTargets = [], baselineTargets = [] }) {
  const notes = [];
  const lexicon = buildLexicon({ extra: config["extra-phrases"], allow: config["allow-phrases"] });
  const explicit = config.thresholds || {};

  let baseline = null;
  if (baselineTargets.length > 0) {
    const docs = [];
    for (const rel of baselineTargets.slice(0, config["max-files"])) {
      const abs = confinedFile(workspaceReal, rel);
      if (!abs) continue;
      const r = readCapped(abs, config["max-file-bytes"]);
      if (r.text !== undefined) docs.push(r.text);
    }
    const cal = calibrate(docs, { thresholds: explicit });
    // Explicit thresholds win over anything the baseline suggests.
    const applied = {};
    for (const [k, v] of Object.entries(cal.thresholds)) {
      if (!(k in explicit)) applied[k] = v;
    }
    baseline = { files: cal.files, derived: cal.thresholds, applied };
  }

  const thresholds = { ...DEFAULT_THRESHOLDS, ...(baseline ? baseline.applied : {}), ...explicit };

  let list = targets;
  if (list.length > config["max-files"]) {
    notes.push(`${list.length} files matched. Only the first ${config["max-files"]} were audited (max-files).`);
    list = list.slice(0, config["max-files"]);
  }

  const results = [];
  for (const rel of list) {
    const abs = confinedFile(workspaceReal, rel);
    if (!abs) {
      notes.push(`Skipped ${rel}: not a regular file inside the workspace.`);
      continue;
    }
    const r = readCapped(abs, config["max-file-bytes"]);
    if (r.skipped) {
      notes.push(`Skipped ${rel}: ${r.skipped}.`);
      continue;
    }
    results.push(analyzeText(r.text, { file: rel, thresholds, checks: config.checkSet, lexicon }));
  }
  const duplicates = applyRepetition(results, config.checkSet);

  for (const rel of metaTargets.slice(0, config["max-files"])) {
    const abs = confinedFile(workspaceReal, rel);
    if (!abs) continue;
    const r = readCapped(abs, config["max-file-bytes"]);
    if (r.skipped) {
      notes.push(`Skipped ${rel}: ${r.skipped}.`);
      continue;
    }
    const res = analyzeJson(r.text, { file: rel, checks: config.checkSet, lexicon });
    if (res.error) notes.push(`${rel}: ${res.error}`);
    results.push(res);
  }

  return { results, duplicates, baseline, thresholds, notes };
}
