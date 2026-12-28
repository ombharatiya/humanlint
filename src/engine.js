// Scoring engine. Pure functions over text: no file system, no network.
// This file runs in Node and in the browser.

import { IMPERATIVE_CLOSERS, STRUCTURAL, TYPOGRAPHY_RE, TYPOGRAPHY_NAMES, buildLexicon } from "./patterns.js";
import { parseMarkdown, countWords, stripInlineMarkdown, splitSentences, inlinePlain, MAX_LINE_CHARS } from "./markdown.js";
import { plural } from "./format.js";

export { parseMarkdown, countWords, stripInlineMarkdown, splitSentences, inlinePlain };

export const CHECKS = [
  "typography",
  "listicle",
  "lexical",
  "structural",
  "negation",
  "rhythm",
  "bold",
  "punctuation",
  "cadence",
  "repetition",
];

// Most a check can cost one file.
export const CHECK_CAPS = Object.freeze({
  typography: 20,
  listicle: 22,
  lexical: 18,
  structural: 18,
  negation: 8,
  rhythm: 40,
  bold: 10,
  punctuation: 11,
  cadence: 4,
  repetition: 8,
});

// Every threshold with its default and the range a consumer may set.
export const THRESHOLD_SPECS = Object.freeze({
  "listicle-min-items": { default: 3, min: 1, max: 1000, integer: true },
  "listicle-max-per-1k": { default: 1.5, min: 0, max: 1000 },
  "min-cv": { default: 0.5, min: 0, max: 5 },
  "short-sentence-words": { default: 8, min: 1, max: 100, integer: true },
  "min-short-pct": { default: 20, min: 0, max: 100 },
  "max-mean-length": { default: 20, min: 1, max: 1000 },
  "monotone-min-words": { default: 13, min: 1, max: 1000, integer: true },
  "monotone-max-words": { default: 32, min: 1, max: 1000, integer: true },
  "monotone-min-run": { default: 7, min: 2, max: 1000, integer: true },
  "min-sentences-for-rhythm": { default: 10, min: 2, max: 100000, integer: true },
  "max-negation-contrasts": { default: 2, min: 0, max: 1000, integer: true },
  "max-bold-per-1k": { default: 4, min: 0, max: 1000 },
  "max-colons-per-1k": { default: 11, min: 0, max: 1000 },
  "max-parens-per-1k": { default: 8.5, min: 0, max: 1000 },
  "min-paragraphs-for-cadence": { default: 10, min: 1, max: 100000, integer: true },
  "min-one-sentence-para-pct": { default: 10, min: 0, max: 100 },
  "min-words-for-density": { default: 250, min: 1, max: 100000, integer: true },
});

export const DEFAULT_THRESHOLDS = Object.freeze(
  Object.fromEntries(Object.entries(THRESHOLD_SPECS).map(([k, s]) => [k, s.default])),
);

/**
 * Check a mapping of threshold overrides. Returns a clean { name: number }
 * object or throws an Error whose message names the problem.
 */
export function validateThresholds(obj) {
  const out = {};
  for (const [k, raw] of Object.entries(obj || {})) {
    const spec = Object.prototype.hasOwnProperty.call(THRESHOLD_SPECS, k) ? THRESHOLD_SPECS[k] : null;
    if (!spec) throw new Error(`Unknown threshold "${k}". Known thresholds: ${Object.keys(THRESHOLD_SPECS).join(", ")}.`);
    const text = typeof raw === "string" ? raw.trim() : raw;
    const n = typeof text === "number" ? text : typeof text === "string" && text !== "" ? Number(text) : NaN;
    if (!Number.isFinite(n) || n < spec.min || n > spec.max || (spec.integer && !Number.isInteger(n))) {
      throw new Error(`Threshold "${k}" must be ${spec.integer ? "a whole number" : "a number"} from ${spec.min} to ${spec.max}, got "${raw}".`);
    }
    out[k] = n;
  }
  return out;
}

// Findings kept per file. A megabyte of one filler word repeated would be
// a hundred thousand findings, and two hundred such files would not fit in
// memory. The score and the counts still cover all of them.
export const MAX_FINDINGS = 1000;

const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const clampScore = (s) => Math.max(0, Math.min(100, Math.round(s)));

export function gradeFor(score) {
  return score >= 85 ? "human" : score >= 70 ? "mixed" : "sloppy";
}

// Raw metrics only. Kept separate so baseline calibration can reuse it.
export function measure(parsed, thresholds) {
  const t = { ...DEFAULT_THRESHOLDS, ...(thresholds || {}) };

  let words = 0;
  const sentences = [];
  for (const b of parsed.blocks) {
    words += countWords(b.plain);
    for (const s of b.sentences) sentences.push(s);
  }
  // A density on a handful of words is noise: one bold word in a
  // three-line note is not "heavy bolding". Short documents are measured
  // as if they had min-words-for-density words.
  const basis = Math.max(words, t["min-words-for-density"]);
  const per1k = (n) => (words > 0 ? (n / basis) * 1000 : 0);

  const counts = sentences.map((s) => s.words);
  const n = counts.length || 1;
  const mean = counts.reduce((a, b) => a + b, 0) / n;
  const variance = counts.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;
  const shortPct = (counts.filter((w) => w <= t["short-sentence-words"]).length / n) * 100;

  // Runs of medium-length sentences, in document order.
  const monotoneRuns = [];
  const minRun = Math.max(2, t["monotone-min-run"]);
  let run = 0;
  for (let i = 0; i <= sentences.length; i++) {
    const w = i < sentences.length ? sentences[i].words : -1;
    if (w >= t["monotone-min-words"] && w <= t["monotone-max-words"]) {
      run++;
      continue;
    }
    if (run >= minRun) {
      const first = sentences[i - run];
      const last = sentences[i - 1];
      monotoneRuns.push({ line: first.line, start: first.start, end: last.end, length: run });
    }
    run = 0;
  }

  let boldSpans = 0;
  let colons = 0;
  let parens = 0;
  let oneSentence = 0;
  for (const p of parsed.paragraphs) {
    boldSpans += p.bold;
    // Not the colon in 10:30 or 3:1. Parentheticals of four characters or more.
    colons += (p.plain.match(/(?<!\d):(?!\d)/g) || []).length;
    parens += (p.plain.match(/\([^()]{4,}\)/g) || []).length;
    if (p.sentences.length === 1) oneSentence++;
  }
  const paragraphs = parsed.paragraphs.length;

  return {
    words,
    sentences: sentences.length,
    meanSentenceLen: round1(mean),
    burstinessCV: round2(cv),
    shortSentencePct: round1(shortPct),
    boldLeadBullets: parsed.boldLeadBullets.length,
    boldLeadPer1k: round1(per1k(parsed.boldLeadBullets.length)),
    proseBoldSpans: boldSpans,
    proseBoldPer1k: round1(per1k(boldSpans)),
    colons,
    colonsPer1k: round1(per1k(colons)),
    parens,
    parensPer1k: round1(per1k(parens)),
    paragraphs,
    oneSentParaPct: paragraphs > 0 ? Math.round((oneSentence / paragraphs) * 100) : 0,
    lexicalPer1k: per1k(parsed.lexicalHits.length),
    monotoneRuns,
    sentenceLengths: counts,
  };
}

function closingCheck(parsed) {
  const last = parsed.paragraphs[parsed.paragraphs.length - 1];
  const s = last && last.sentences[last.sentences.length - 1];
  if (!s) return null;
  const commas = (s.text.match(/,/g) || []).length;
  if (!IMPERATIVE_CLOSERS.test(s.text) || commas < 2 || s.words < 22) return null;
  const { message, hint } = STRUCTURAL.formulaic_imperative_closing;
  return { id: "formulaic_imperative_closing", line: s.line, start: s.start, end: s.end, message, hint };
}

function typographyMessage(chars) {
  const names = [...new Set(chars.map((c) => TYPOGRAPHY_NAMES[c] || "special character"))];
  const codes = chars.map((c) => "U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"));
  const label = names.join(" and ");
  return `${label[0].toUpperCase()}${label.slice(1)} (${codes.join(", ")}).`;
}

const TYPOGRAPHY_HINT = "Use a plain hyphen, comma, or straight quote.";

function listPhrases(labels, max = 5) {
  const unique = [...new Set(labels)];
  const shown = unique.slice(0, max).join(", ");
  return unique.length > max ? `${shown}, and ${unique.length - max} more` : shown;
}

/**
 * Analyze one Markdown document.
 *
 * opts: { file, thresholds, checks: Set, lexicon, detail }
 *
 * Returns { file, kind, score, grade, metrics, deductions, findings,
 * headings }. Each finding has a line and, where it points at a span, a
 * column, endLine, endColumn (1-based, inclusive), and start/end offsets
 * into the input. At most MAX_FINDINGS findings are kept, the first ones in
 * the document, and `findingsOmitted` counts the rest. With `detail`, the
 * result also carries `sentences`, one { words, start, end, line } per
 * sentence, for a rhythm chart.
 */
export function analyzeText(raw, opts = {}) {
  const t = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds || {}) };
  const checks = opts.checks || new Set(CHECKS);
  const lexicon = opts.lexicon || buildLexicon();
  const on = (c) => checks.has(c);

  const parsed = parseMarkdown(raw, on("lexical") ? lexicon : []);
  const closing = on("structural") ? closingCheck(parsed) : null;
  if (closing) parsed.structuralHits.push(closing);
  const m = measure(parsed, t);

  const findings = [];
  const deductions = [];
  let score = 100;
  const deduct = (check, pts, reason, threshold) => {
    const r = round1(pts);
    if (r <= 0) return;
    score -= r;
    deductions.push(threshold ? { check, pts: r, reason, threshold } : { check, pts: r, reason });
  };
  const add = (check, hit, message, hint, extra) => {
    const f = { line: hit.line, check, message, hint, ...extra };
    if (hit.start !== undefined) {
      const a = parsed.locate(hit.start);
      const b = parsed.locate(Math.max(hit.start, hit.end - 1));
      Object.assign(f, { line: a.line, column: a.column, endLine: b.line, endColumn: b.column, start: hit.start, end: hit.end });
    }
    findings.push(f);
  };

  if (on("typography") && parsed.typographyHits.length > 0) {
    const n = parsed.typographyHits.length;
    deduct("typography", Math.min(CHECK_CAPS.typography, n * 5), `${plural(n, "line")} with em dashes, en dashes, or curly quotes`);
    for (const h of parsed.typographyHits) add("typography", h, typographyMessage(h.chars), TYPOGRAPHY_HINT, { ranges: h.ranges });
  }

  if (on("listicle") && m.boldLeadBullets >= t["listicle-min-items"]) {
    const limit = t["listicle-max-per-1k"];
    const excess = Math.max(0, m.boldLeadPer1k - limit);
    deduct(
      "listicle",
      Math.min(CHECK_CAPS.listicle, excess * 2.2),
      `${plural(m.boldLeadBullets, "list item")} open with a bold label (${m.boldLeadPer1k} per 1,000 words, limit ${limit})`,
      "listicle-max-per-1k",
    );
    if (excess > 0) {
      for (const b of parsed.boldLeadBullets) add("listicle", b, "List item that opens with a bold label.", "Turn most of these into prose or a compact table.");
    }
  }

  if (on("lexical") && parsed.lexicalHits.length > 0) {
    const n = parsed.lexicalHits.length;
    const pts = n * 2 + Math.max(0, m.lexicalPer1k - 2) * 1.5;
    deduct("lexical", Math.min(CHECK_CAPS.lexical, pts), `${plural(n, "filler phrase")} (${listPhrases(parsed.lexicalHits.map((h) => h.label))})`);
    for (const h of parsed.lexicalHits) add("lexical", h, `Filler phrase "${h.label}".`, h.hint, { phrase: h.label, match: h.match });
  }

  if (on("structural")) {
    const hits = parsed.structuralHits.filter((h) => h.id !== "negation_contrast");
    if (hits.length > 0) {
      const pts = hits.reduce((s, h) => s + STRUCTURAL[h.id].weight, 0);
      const kinds = [...new Set(hits.map((h) => STRUCTURAL[h.id].label))].join(", ");
      deduct("structural", Math.min(CHECK_CAPS.structural, pts), `${plural(hits.length, "template pattern")} (${kinds})`);
      for (const h of hits) add("structural", h, h.message, h.hint, { id: h.id });
    }
  }

  if (on("negation")) {
    const hits = parsed.structuralHits.filter((h) => h.id === "negation_contrast");
    const max = t["max-negation-contrasts"];
    if (hits.length > max) {
      deduct("negation", Math.min(CHECK_CAPS.negation, (hits.length - max) * 2.5), `${plural(hits.length, '"not X, it is Y" contrast')} (limit ${max})`, "max-negation-contrasts");
      for (const h of hits) add("negation", h, h.message, h.hint);
    }
  }

  const rhythmApplies = m.sentences >= Math.max(2, t["min-sentences-for-rhythm"]);
  if (on("rhythm") && rhythmApplies) {
    if (m.burstinessCV < t["min-cv"]) {
      deduct("rhythm", Math.min(10, (t["min-cv"] - m.burstinessCV) * 50), `Sentence lengths barely vary (variation ${m.burstinessCV.toFixed(2)}, want ${t["min-cv"]} or more)`, "min-cv");
    }
    if (m.shortSentencePct < t["min-short-pct"]) {
      deduct(
        "rhythm",
        Math.min(12, (t["min-short-pct"] - m.shortSentencePct) * 0.85),
        `Few short sentences (${m.shortSentencePct}% have ${t["short-sentence-words"]} words or fewer, want ${t["min-short-pct"]}% or more)`,
        "min-short-pct",
      );
    }
    if (m.meanSentenceLen > t["max-mean-length"]) {
      deduct("rhythm", Math.min(10, (m.meanSentenceLen - t["max-mean-length"]) * 1.8), `Long sentences on average (${m.meanSentenceLen} words, limit ${t["max-mean-length"]})`, "max-mean-length");
    }
    if (m.monotoneRuns.length > 0) {
      const k = m.monotoneRuns.length;
      deduct("rhythm", Math.min(8, k * 2.5), `${plural(k, "run")} of ${t["monotone-min-run"]} or more medium-length sentences in a row`, "monotone-min-run");
      for (const r of m.monotoneRuns) add("rhythm", r, `${r.length} medium-length sentences in a row.`, "Break the run with a short sentence.");
    }
  }

  if (on("bold") && m.proseBoldPer1k > t["max-bold-per-1k"]) {
    deduct(
      "bold",
      Math.min(CHECK_CAPS.bold, (m.proseBoldPer1k - t["max-bold-per-1k"]) * 1.4),
      `Bold used heavily in paragraphs (${plural(m.proseBoldSpans, "span")}, ${m.proseBoldPer1k} per 1,000 words, limit ${t["max-bold-per-1k"]})`,
      "max-bold-per-1k",
    );
  }

  if (on("punctuation")) {
    if (m.colonsPer1k > t["max-colons-per-1k"]) {
      deduct("punctuation", Math.min(6, (m.colonsPer1k - t["max-colons-per-1k"]) * 0.7), `Many colons (${m.colonsPer1k} per 1,000 words, limit ${t["max-colons-per-1k"]})`, "max-colons-per-1k");
    }
    if (m.parensPer1k > t["max-parens-per-1k"]) {
      deduct("punctuation", Math.min(5, (m.parensPer1k - t["max-parens-per-1k"]) * 0.8), `Many parentheticals (${m.parensPer1k} per 1,000 words, limit ${t["max-parens-per-1k"]})`, "max-parens-per-1k");
    }
  }

  if (on("cadence") && m.paragraphs >= t["min-paragraphs-for-cadence"] && m.oneSentParaPct < t["min-one-sentence-para-pct"]) {
    deduct("cadence", CHECK_CAPS.cadence, `Almost no one-sentence paragraphs (${m.oneSentParaPct}%, want ${t["min-one-sentence-para-pct"]}% or more)`, "min-one-sentence-para-pct");
  }

  findings.sort(byPosition);
  const omitted = Math.max(0, findings.length - MAX_FINDINGS);
  findings.length = Math.min(findings.length, MAX_FINDINGS);
  const { monotoneRuns, lexicalPer1k, sentenceLengths, ...metrics } = m;
  metrics.monotoneRuns = monotoneRuns.length;
  metrics.rhythmApplied = rhythmApplies;

  const finalScore = clampScore(score);
  const result = {
    file: opts.file || "<input>",
    kind: "markdown",
    score: finalScore,
    grade: gradeFor(finalScore),
    metrics,
    deductions,
    findings,
    headings: parsed.headings.map((h) => ({ line: h.line, text: h.text })),
  };
  if (omitted) result.findingsOmitted = omitted;
  if (opts.detail) {
    result.sentences = parsed.blocks.flatMap((b) => b.sentences.map((s) => ({ words: s.words, start: s.start, end: s.end, line: s.line })));
  }
  return result;
}

function byPosition(a, b) {
  return a.line - b.line || (a.column || 0) - (b.column || 0);
}

// Section names that every README and docs page shares. Repeating them
// across files is convention, not a template.
const CONVENTIONAL_HEADINGS = new Set([
  "installation", "install", "setup", "usage", "quick start", "quickstart", "getting started", "overview",
  "introduction", "intro", "background", "motivation", "requirements", "prerequisites", "configuration",
  "options", "settings", "examples", "example", "api", "api reference", "reference", "references", "faq",
  "troubleshooting", "contributing", "license", "licence", "changelog", "roadmap", "credits",
  "acknowledgements", "acknowledgments", "authors", "maintainers", "support", "security", "testing", "tests",
  "development", "features", "table of contents", "contents", "see also", "related", "resources",
  "further reading", "next steps", "notes", "limitations", "limits", "known issues", "description", "details",
  "inputs", "outputs", "parameters", "arguments", "returns", "deployment", "architecture", "design", "goals",
  "non-goals", "alternatives", "how it works", "links", "code of conduct",
].map(normalizeHeading));

function normalizeHeading(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * Cross-file heading repetition. Mutates `results`: adds findings and
 * deducts points from every file that shares a heading with another file.
 * Returns the repeated headings as [{ heading, files }].
 */
export function applyRepetition(results, checks) {
  if (!checks.has("repetition")) return [];
  const byHeading = new Map();
  for (const r of results) {
    if (r.kind !== "markdown") continue;
    for (const h of r.headings) {
      const norm = normalizeHeading(h.text);
      if (norm.length < 4 || CONVENTIONAL_HEADINGS.has(norm)) continue;
      if (!byHeading.has(norm)) byHeading.set(norm, []);
      byHeading.get(norm).push({ result: r, line: h.line, text: h.text });
    }
  }
  const duplicates = [];
  const perFile = new Map();
  for (const uses of byHeading.values()) {
    const files = [...new Set(uses.map((u) => u.result.file))];
    if (files.length < 2) continue;
    duplicates.push({ heading: uses[0].text, files });
    for (const u of uses) {
      u.result.findings.push({ line: u.line, check: "repetition", message: `Heading repeated in ${files.length} files.`, hint: "Give each document its own subheads." });
      perFile.set(u.result, (perFile.get(u.result) || 0) + 1);
    }
  }
  for (const [r, count] of perFile) {
    const pts = Math.min(CHECK_CAPS.repetition, count * 2);
    r.deductions.push({ check: "repetition", pts, reason: `${plural(count, "heading")} also used in other files` });
    r.score = clampScore(r.score - pts);
    r.grade = gradeFor(r.score);
    r.findings.sort(byPosition);
  }
  return duplicates;
}

// ------------------------------------------------------------ JSON files

const MAX_JSON_STRINGS = 20000;
const MAX_JSON_PATH = 160;

// "posts[3].title", kept short. A file nested ten thousand levels deep
// would otherwise put ten thousand levels into every message.
function jsonPath(parent, part) {
  const path = parent && !part.startsWith("[") ? `${parent}.${part}` : parent + part;
  return path.length > MAX_JSON_PATH ? "..." + path.slice(-(MAX_JSON_PATH - 3)) : path;
}

// Line of the first occurrence of each string in a JSON source, found in
// one pass. Looking a string up per finding would be quadratic.
function jsonStringLines(raw) {
  const lines = new Map();
  let line = 1;
  const n = raw.length;
  for (let i = 0; i < n; i++) {
    const c = raw.charCodeAt(i);
    if (c === 10) line++;
    if (c !== 34) continue;
    let j = i + 1;
    while (j < n) {
      const d = raw.charCodeAt(j);
      if (d === 92) j++;
      else if (d === 34) break;
      j++;
    }
    let value;
    try {
      value = JSON.parse(raw.slice(i, j + 1));
    } catch {
      value = undefined;
    }
    if (typeof value === "string" && !lines.has(value)) lines.set(value, line);
    i = j;
  }
  return lines;
}

/**
 * Analyze a JSON metadata file: every string value is checked for
 * typography and filler phrases. opts: { file, checks, lexicon }
 */
export function analyzeJson(raw, opts = {}) {
  const checks = opts.checks || new Set(CHECKS);
  const lexicon = opts.lexicon || buildLexicon();
  const file = opts.file || "<input>";
  const base = { file, kind: "meta", metrics: {}, deductions: [], findings: [], headings: [] };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    // The engine's own message can quote the file. Keep ours fixed.
    return { ...base, score: 100, grade: gradeFor(100), error: "Not valid JSON, so it was not checked." };
  }
  let lineIndex = null;
  const lineOf = (s) => {
    lineIndex ??= jsonStringLines(raw);
    return lineIndex.get(s) || 1;
  };
  const findings = [];
  let omitted = 0;
  const note = (f) => {
    if (findings.length < MAX_FINDINGS) findings.push(f);
    else omitted++;
  };
  let typo = 0;
  let lex = 0;
  let seen = 0;
  // An explicit stack, so a deeply nested file cannot overflow the call stack.
  const stack = [[data, ""]];
  while (stack.length && seen < MAX_JSON_STRINGS) {
    const [v, where] = stack.pop();
    if (typeof v === "string") {
      seen++;
      const s = v.slice(0, MAX_LINE_CHARS);
      const at = where || "the top level";
      if (checks.has("typography")) {
        const found = s.match(TYPOGRAPHY_RE);
        if (found) {
          typo++;
          note({ line: lineOf(v), check: "typography", message: `${typographyMessage([...new Set(found)]).slice(0, -1)} in ${at}.`, hint: TYPOGRAPHY_HINT, path: where });
        }
      }
      if (checks.has("lexical")) {
        for (const pat of lexicon) {
          pat.regex.lastIndex = 0;
          const hit = pat.regex.test(s);
          pat.regex.lastIndex = 0;
          if (!hit) continue;
          lex++;
          note({ line: lineOf(v), check: "lexical", message: `Filler phrase "${pat.label}" in ${at}.`, hint: pat.hint, phrase: pat.label, path: where });
        }
      }
    } else if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push([v[i], jsonPath(where, `[${i}]`)]);
    } else if (v && typeof v === "object") {
      const keys = Object.keys(v);
      for (let i = keys.length - 1; i >= 0; i--) stack.push([v[keys[i]], jsonPath(where, keys[i])]);
    }
  }
  const deductions = [];
  let score = 100;
  if (typo) {
    const pts = Math.min(CHECK_CAPS.typography, typo * 5);
    score -= pts;
    deductions.push({ check: "typography", pts, reason: `${plural(typo, "string")} with em dashes, en dashes, or curly quotes` });
  }
  if (lex) {
    const pts = Math.min(CHECK_CAPS.lexical, lex * 2);
    score -= pts;
    deductions.push({ check: "lexical", pts, reason: plural(lex, "filler phrase") });
  }
  findings.sort(byPosition);
  const s = clampScore(score);
  const result = { ...base, score: s, grade: gradeFor(s), metrics: { strings: seen }, deductions, findings };
  if (omitted) result.findingsOmitted = omitted;
  return result;
}

// ------------------------------------------------------------- baseline

/**
 * Derive thresholds from the consumer's own reference writing. Explicit
 * thresholds always win over these; see audit.js.
 */
export function calibrate(rawDocs, opts = {}) {
  const t = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds || {}) };
  const ms = rawDocs.map((raw) => measure(parseMarkdown(raw, []), t)).filter((m) => m.words > 0);
  if (ms.length === 0) return { files: 0, thresholds: {} };
  const max = (pick) => ms.reduce((a, m) => Math.max(a, pick(m)), -Infinity);
  const derived = {
    "max-bold-per-1k": round1(max((m) => m.proseBoldPer1k) + 1),
    "max-colons-per-1k": round1(max((m) => m.colonsPer1k) + 2),
    "max-parens-per-1k": round1(max((m) => m.parensPer1k) + 2),
    "listicle-max-per-1k": round1(max((m) => m.boldLeadPer1k) + 0.5),
  };
  const rhythm = ms.filter((m) => m.sentences >= t["min-sentences-for-rhythm"]);
  if (rhythm.length > 0) {
    const min = (pick) => rhythm.reduce((a, m) => Math.min(a, pick(m)), Infinity);
    derived["min-cv"] = Math.max(0, round2(min((m) => m.burstinessCV) - 0.05));
    derived["min-short-pct"] = Math.max(0, round1(min((m) => m.shortSentencePct) - 5));
    derived["max-mean-length"] = round1(rhythm.reduce((a, m) => Math.max(a, m.meanSentenceLen), 0) + 2);
  }
  return { files: ms.length, thresholds: derived };
}
