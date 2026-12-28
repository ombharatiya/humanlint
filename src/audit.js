// Ties discovery, reading, and scoring together. Shared by the action and
// the CLI. Files are only ever read as UTF-8 text.

import fs from "node:fs";
import { analyzeText, analyzeJson, applyRepetition, calibrate, DEFAULT_THRESHOLDS } from "./engine.js";
import { buildLexicon, unusedAllowPhrases } from "./patterns.js";
import { plural } from "./format.js";
import { compileGlobs, confinedFile, walk } from "./glob.js";

// Refuse to follow a symlink at the last path component, where the
// platform supports it. confinedFile() has already checked the whole path;
// this closes the gap between that check and the read.
const O_NOFOLLOW = fs.constants.O_NOFOLLOW || 0;

/**
 * Read a file as text, but never more than maxBytes of it.
 * Returns { text } or { skipped: reason }.
 */
export function readCapped(abs, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(abs, fs.constants.O_RDONLY | O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { skipped: "not a regular file" };
    if (st.size > maxBytes) return { skipped: `larger than ${maxBytes} bytes` };
    // One byte more than the limit, so a file that grew after the stat is caught.
    const buf = Buffer.alloc(Math.min(st.size, maxBytes) + 1);
    let n = 0;
    while (n < buf.length) {
      const got = fs.readSync(fd, buf, n, buf.length - n, null);
      if (got === 0) break;
      n += got;
    }
    if (n > maxBytes) return { skipped: `larger than ${maxBytes} bytes` };
    const data = buf.subarray(0, n);
    if (data.includes(0)) return { skipped: "looks binary" };
    return { text: data.toString("utf8") };
  } catch {
    return { skipped: "could not be read" };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Select files to audit. Returns { files, missing }.
 *
 * candidates: optional list of relative paths, for example the files a pull
 * request changed. When omitted the workspace is walked. `missing` lists
 * candidates that match the globs but are not regular files in the
 * workspace, which usually means the wrong commit is checked out.
 */
export function selectFiles(workspaceReal, globs, candidates) {
  const match = compileGlobs(globs);
  if (!candidates) return { files: walk(workspaceReal, match), missing: [] };
  const files = new Set();
  const missing = [];
  for (const rel of candidates) {
    if (typeof rel !== "string" || rel.includes("\\") || !match(rel)) continue;
    if (confinedFile(workspaceReal, rel)) files.add(rel);
    else missing.push(rel);
  }
  return { files: [...files].sort(), missing };
}

/**
 * Score a set of files. `texts` adds documents that are already in memory,
 * as [{ file, text }], for input that did not come from a file.
 */
export function runAudit({ workspaceReal, config, targets, metaTargets = [], baselineTargets = [], texts = [] }) {
  const notes = [];
  const maxFiles = config["max-files"];
  const maxBytes = config["max-file-bytes"];
  const phrases = { extra: config["extra-phrases"], allow: config["allow-phrases"] };
  const lexicon = buildLexicon(phrases);
  const unused = unusedAllowPhrases(phrases);
  if (unused.length > 0) {
    notes.push(`allow-phrases: ${unused.map((u) => `"${u}"`).join(", ")} did not match any built-in or extra phrase. Check the spelling against the phrase list in the README.`);
  }
  const explicit = config.thresholds || {};

  let baseline = null;
  if (config["baseline-files"] && config["baseline-files"].length > 0) {
    const docs = [];
    if (baselineTargets.length > maxFiles) {
      notes.push(`${baselineTargets.length} baseline files matched. Only the first ${maxFiles} were used (max-files).`);
    }
    for (const rel of baselineTargets.slice(0, maxFiles)) {
      const abs = confinedFile(workspaceReal, rel);
      if (!abs) continue;
      const r = readCapped(abs, maxBytes);
      if (r.text !== undefined) docs.push(r.text);
      else notes.push(`Baseline file ${rel} was skipped: ${r.skipped}.`);
    }
    const cal = calibrate(docs, { thresholds: explicit });
    if (cal.files === 0) {
      notes.push("baseline-files matched no readable prose, so the default thresholds were used.");
    } else {
      // Explicit thresholds win over anything the baseline suggests.
      const applied = {};
      for (const [k, v] of Object.entries(cal.thresholds)) {
        if (!(k in explicit)) applied[k] = v;
      }
      baseline = { files: cal.files, derived: cal.thresholds, applied };
    }
  }

  const thresholds = { ...DEFAULT_THRESHOLDS, ...(baseline ? baseline.applied : {}), ...explicit };

  let list = targets;
  if (list.length > maxFiles) {
    notes.push(`${plural(list.length, "file")} matched. Only the first ${maxFiles} were audited, so the rest are unchecked. Raise max-files or narrow files.`);
    list = list.slice(0, maxFiles);
  }

  const results = [];
  for (const rel of list) {
    const abs = confinedFile(workspaceReal, rel);
    if (!abs) {
      notes.push(`Skipped ${rel}: not a regular file inside the workspace. Symlinks are not followed.`);
      continue;
    }
    const r = readCapped(abs, maxBytes);
    if (r.skipped) {
      notes.push(`Skipped ${rel}: ${r.skipped}.`);
      continue;
    }
    results.push(analyzeText(r.text, { file: rel, thresholds, checks: config.checkSet, lexicon }));
  }
  for (const doc of texts) {
    results.push(analyzeText(doc.text, { file: doc.file, thresholds, checks: config.checkSet, lexicon }));
  }
  const duplicates = applyRepetition(results, config.checkSet);

  if (metaTargets.length > maxFiles) {
    notes.push(`${metaTargets.length} meta files matched. Only the first ${maxFiles} were checked (max-files).`);
  }
  for (const rel of metaTargets.slice(0, maxFiles)) {
    const abs = confinedFile(workspaceReal, rel);
    if (!abs) {
      notes.push(`Skipped ${rel}: not a regular file inside the workspace. Symlinks are not followed.`);
      continue;
    }
    const r = readCapped(abs, maxBytes);
    if (r.skipped) {
      notes.push(`Skipped ${rel}: ${r.skipped}.`);
      continue;
    }
    const res = analyzeJson(r.text, { file: rel, checks: config.checkSet, lexicon });
    if (res.error) {
      // Not listed as a result: a file that was not checked has no score.
      notes.push(`Skipped ${rel}: not valid JSON.`);
      continue;
    }
    results.push(res);
  }

  return { results, duplicates, baseline, thresholds, notes };
}
