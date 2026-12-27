// Scoring engine. Pure functions over text: no file system, no network.

import {
  STRUCTURAL_LINE_PATTERNS,
  STRUCTURAL_WEIGHTS,
  IMPERATIVE_CLOSERS,
  TYPOGRAPHY_RE,
  buildLexicon,
} from "./patterns.js";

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

export const DEFAULT_THRESHOLDS = Object.freeze({
  "listicle-min-items": 3,
  "listicle-max-per-1k": 1.5,
  "min-cv": 0.5,
  "short-sentence-words": 8,
  "min-short-pct": 20,
  "max-mean-length": 20,
  "monotone-min-words": 13,
  "monotone-max-words": 32,
  "monotone-min-run": 7,
  "min-sentences-for-rhythm": 10,
  "max-negation-contrasts": 2,
  "max-bold-per-1k": 4,
  "max-colons-per-1k": 11,
  "max-parens-per-1k": 8.5,
  "min-paragraphs-for-cadence": 10,
  "min-one-sentence-para-pct": 10,
});

// Lines longer than this are truncated before analysis. It keeps every
// per-line regex bounded even on minified or generated input.
const MAX_LINE_CHARS = 5000;

export function stripInlineMarkdown(text) {
  return text
    .replace(/`[^`]*`/g, " CODE ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "URL")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/<[^<>]{1,200}>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function countWords(s) {
  const m = s.match(/[A-Za-z0-9]+(?:['\u2019-][A-Za-z0-9]+)*/g);
  return m ? m.length : 0;
}

export function splitSentences(text) {
  const protectedText = text
    .replace(/\b(e\.g|i\.e|vs|Dr|Mr|Mrs|Ms|St|Jr|Sr|etc|Fig|No|v\d)\./gi, "$1<DOT>")
    .replace(/(\d)\.(\d)/g, "$1<DOT>$2")
    .replace(/\.\.\./g, "<ELLIPSIS>");
  return protectedText
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.replace(/<DOT>/g, ".").replace(/<ELLIPSIS>/g, "...").trim())
    .filter((s) => s.length > 0 && countWords(s) >= 1);
}

function stripFrontMatter(lines) {
  if (lines[0] !== undefined && lines[0].trim() === "---") {
    for (let i = 1; i < Math.min(lines.length, 200); i++) {
      if (lines[i].trim() === "---" || lines[i].trim() === "...") {
        return i + 1;
      }
    }
  }
  return 0;
}

export function parseMarkdown(raw, lexicon) {
  const lines = raw.split(/\r?\n/);
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  const proseLines = [];
  const headings = [];
  const bulletLines = [];
  const boldLeadBullets = [];
  const typographyHits = [];
  const structuralHits = [];
  const lexicalHits = [];
  const paragraphs = [];
  let currentPara = [];

  const flushPara = () => {
    if (currentPara.length > 0) {
      paragraphs.push({
        startLine: currentPara[0].lineNo,
        text: currentPara.map((x) => x.text).join(" ").trim(),
      });
      currentPara = [];
    }
  };

  const start = stripFrontMatter(lines);
  let inHtmlComment = false;

  for (let i = start; i < lines.length; i++) {
    const lineNo = i + 1;
    const rawLine = lines[i].length > MAX_LINE_CHARS ? lines[i].slice(0, MAX_LINE_CHARS) : lines[i];
    const trimmed = rawLine.trim();

    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      flushPara();
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
      } else if (trimmed[0] === fenceChar && fenceMatch[1].length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    // HTML comments are not prose.
    if (inHtmlComment) {
      if (trimmed.includes("-->")) inHtmlComment = false;
      continue;
    }
    if (trimmed.startsWith("<!--")) {
      flushPara();
      if (!trimmed.includes("-->")) inHtmlComment = true;
      continue;
    }

    const typo = rawLine.match(TYPOGRAPHY_RE);
    if (typo) {
      typographyHits.push({ line: lineNo, chars: [...new Set(typo)], snippet: trimmed.slice(0, 100) });
    }

    if (trimmed === "" || /^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed) || /^_{3,}$/.test(trimmed)) {
      flushPara();
      continue;
    }

    if (/^!\[.*\]\(.*\)$/.test(trimmed) || /^\|.*\|$/.test(trimmed) || /^</.test(trimmed)) {
      flushPara();
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      headings.push({ line: lineNo, level: headingMatch[1].length, text: headingMatch[2].trim() });
      for (const pat of STRUCTURAL_LINE_PATTERNS) {
        if (pat.headingOnly && pat.regex.test(trimmed)) {
          structuralHits.push({ line: lineNo, id: pat.id, message: pat.message, hint: pat.hint, snippet: trimmed });
        }
      }
      continue;
    }

    for (const pat of STRUCTURAL_LINE_PATTERNS) {
      if (pat.headingOnly) continue;
      if (pat.regex.test(trimmed)) {
        structuralHits.push({ line: lineNo, id: pat.id, message: pat.message, hint: pat.hint, snippet: trimmed.slice(0, 110) });
      }
    }

    if (/^\*(Next in the series|Previous in the series|Figure \d+|Part \d+ of \d+)/i.test(trimmed) && trimmed.endsWith("*")) {
      flushPara();
      continue;
    }

    const bulletMatch = rawLine.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (bulletMatch) {
      flushPara();
      const body = bulletMatch[3].trim().replace(/^\[[ xX]\]\s+/, "");
      bulletLines.push({ line: lineNo, text: body });
      if (/^\*\*[^*]{2,110}\*\*(\s|$|[:.-])/.test(body)) {
        boldLeadBullets.push({ line: lineNo, snippet: body.slice(0, 100) });
      }
      proseLines.push({ line: lineNo, text: body, isList: true });
    } else {
      const cleanBlock = trimmed.replace(/^(>\s*)+/, "");
      currentPara.push({ lineNo, text: cleanBlock });
      proseLines.push({ line: lineNo, text: cleanBlock, isList: false });
    }

    const strippedForLexical = stripInlineMarkdown(trimmed);
    for (const pat of lexicon) {
      pat.regex.lastIndex = 0;
      let m;
      while ((m = pat.regex.exec(strippedForLexical)) !== null) {
        lexicalHits.push({ line: lineNo, label: pat.label, hint: pat.hint, snippet: trimmed.slice(0, 110) });
        if (m[0].length === 0) pat.regex.lastIndex++;
      }
    }
  }
  flushPara();

  return { headings, paragraphs, proseLines, bulletLines, boldLeadBullets, typographyHits, structuralHits, lexicalHits };
}

const round1 = (n) => Math.round(n * 10) / 10;

// Raw metrics only. Kept separate so baseline calibration can reuse it.
export function measure(parsed, t) {
  const allProsePlain = parsed.proseLines.map((l) => stripInlineMarkdown(l.text)).join(" ");
  const totalWords = countWords(allProsePlain);
  const per1k = (n) => (totalWords > 0 ? (n / totalWords) * 1000 : 0);

  const sentences = [];
  for (const p of parsed.paragraphs) {
    for (const s of splitSentences(stripInlineMarkdown(p.text))) {
      sentences.push({ line: p.startLine, text: s, words: countWords(s) });
    }
  }
  for (const b of parsed.bulletLines) {
    for (const s of splitSentences(stripInlineMarkdown(b.text))) {
      sentences.push({ line: b.line, text: s, words: countWords(s) });
    }
  }

  const wordCounts = sentences.map((s) => s.words);
  const sentCount = wordCounts.length || 1;
  const meanLen = wordCounts.reduce((a, b) => a + b, 0) / sentCount;
  const variance = wordCounts.reduce((a, b) => a + (b - meanLen) ** 2, 0) / sentCount;
  const cv = meanLen > 0 ? Math.sqrt(variance) / meanLen : 0;
  const shortPct = (wordCounts.filter((w) => w <= t["short-sentence-words"]).length / sentCount) * 100;

  const monotoneRuns = [];
  let curRun = 0;
  for (let i = 0; i <= sentences.length; i++) {
    const w = i < sentences.length ? sentences[i].words : -1;
    if (w >= t["monotone-min-words"] && w <= t["monotone-max-words"]) {
      curRun++;
    } else {
      if (curRun >= t["monotone-min-run"]) {
        monotoneRuns.push({ line: sentences[i - curRun].line, length: curRun });
      }
      curRun = 0;
    }
  }

  let proseBoldSpans = 0;
  let colonCount = 0;
  let parenCount = 0;
  for (const p of parsed.paragraphs) {
    proseBoldSpans += (p.text.match(/\*\*[^*]+\*\*/g) || []).length;
    const plain = stripInlineMarkdown(p.text);
    colonCount += (plain.match(/:/g) || []).length;
    parenCount += (plain.match(/\([^)]{4,}\)/g) || []).length;
  }

  const paraSentenceCounts = parsed.paragraphs.map((p) => splitSentences(stripInlineMarkdown(p.text)).length);
  const oneSentParas = paraSentenceCounts.filter((c) => c === 1).length;
  const oneSentParaPct = parsed.paragraphs.length > 0 ? (oneSentParas / parsed.paragraphs.length) * 100 : 0;

  return {
    words: totalWords,
    sentences: sentences.length,
    meanSentenceLen: round1(meanLen),
    burstinessCV: Math.round(cv * 100) / 100,
    shortSentencePct: round1(shortPct),
    boldLeadBullets: parsed.boldLeadBullets.length,
    boldLeadPer1k: round1(per1k(parsed.boldLeadBullets.length)),
    proseBoldSpans,
    proseBoldPer1k: round1(per1k(proseBoldSpans)),
    colonsPer1k: round1(per1k(colonCount)),
    parensPer1k: round1(per1k(parenCount)),
    paragraphs: parsed.paragraphs.length,
    oneSentParaPct: Math.round(oneSentParaPct),
    lexicalPer1k: per1k(parsed.lexicalHits.length),
    monotoneRuns,
  };
}

function closingCheck(parsed) {
  const lastPara = parsed.paragraphs[parsed.paragraphs.length - 1];
  if (!lastPara) return null;
  const lastSents = splitSentences(stripInlineMarkdown(lastPara.text));
  const finalSent = lastSents[lastSents.length - 1] || "";
  const commas = (finalSent.match(/,/g) || []).length;
  if (IMPERATIVE_CLOSERS.test(finalSent) && commas >= 2 && countWords(finalSent) >= 22) {
    return {
      line: lastPara.startLine,
      id: "formulaic_imperative_closing",
      message: "Formulaic multi-clause imperative wrap-up ('Do A, do B, do C, and never D.').",
      hint: "End on one clear thought instead of recapping every point in a single sentence.",
      snippet: finalSent.slice(0, 120),
    };
  }
  return null;
}

export function gradeFor(score) {
  return score >= 85 ? "human" : score >= 70 ? "mixed" : "sloppy";
}

/**
 * Analyze one Markdown document.
 * opts: { file, thresholds, checks:Set, lexicon }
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
  const deduct = (check, pts, reason) => {
    const r = round1(pts);
    if (r > 0) {
      score -= r;
      deductions.push({ check, pts: r, reason });
    }
  };

  if (on("typography") && parsed.typographyHits.length > 0) {
    const n = parsed.typographyHits.length;
    deduct("typography", Math.min(20, n * 5), `${n} line(s) with em/en dashes or curly quotes`);
    for (const h of parsed.typographyHits) {
      findings.push({ line: h.line, check: "typography", message: `Banned character(s) ${h.chars.map((c) => "U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")).join(" ")}`, hint: "Use a plain hyphen, comma, or straight quote." });
    }
  }

  if (on("listicle") && m.boldLeadBullets >= t["listicle-min-items"]) {
    const excess = Math.max(0, m.boldLeadPer1k - t["listicle-max-per-1k"]);
    deduct("listicle", Math.min(22, excess * 2.2), `${m.boldLeadBullets} bold-lead list items (${m.boldLeadPer1k}/1k words, limit ${t["listicle-max-per-1k"]})`);
    if (excess > 0) {
      for (const b of parsed.boldLeadBullets) {
        findings.push({ line: b.line, check: "listicle", message: "Bold-lead list item.", hint: "Turn most of these into prose or a compact table." });
      }
    }
  }

  if (on("lexical") && parsed.lexicalHits.length > 0) {
    const n = parsed.lexicalHits.length;
    const labels = [...new Set(parsed.lexicalHits.map((h) => h.label))].slice(0, 5).join(", ");
    deduct("lexical", Math.min(18, n * 2 + Math.max(0, m.lexicalPer1k - 2) * 1.5), `${n} filler phrase hit(s) (${labels})`);
    for (const h of parsed.lexicalHits) {
      findings.push({ line: h.line, check: "lexical", message: `Filler phrase "${h.label}".`, hint: h.hint, phrase: h.label });
    }
  }

  if (on("structural")) {
    const hits = parsed.structuralHits.filter((h) => h.id !== "negation_contrast");
    if (hits.length > 0) {
      const pen = hits.reduce((s, h) => s + (STRUCTURAL_WEIGHTS[h.id] ?? 2.5), 0);
      deduct("structural", Math.min(18, pen), `${hits.length} template pattern(s) (${[...new Set(hits.map((h) => h.id))].join(", ")})`);
      for (const h of hits) findings.push({ line: h.line, check: "structural", message: h.message, hint: h.hint });
    }
  }

  const negHits = parsed.structuralHits.filter((h) => h.id === "negation_contrast");
  if (on("negation") && negHits.length > t["max-negation-contrasts"]) {
    const max = t["max-negation-contrasts"];
    deduct("negation", Math.min(8, (negHits.length - max) * 2.5), `${negHits.length} 'not X; it is Y' contrasts (limit ${max})`);
    for (const h of negHits) findings.push({ line: h.line, check: "negation", message: h.message, hint: h.hint });
  }

  const rhythmApplies = m.sentences >= t["min-sentences-for-rhythm"];
  if (on("rhythm") && rhythmApplies) {
    if (m.burstinessCV < t["min-cv"]) {
      deduct("rhythm", Math.min(10, (t["min-cv"] - m.burstinessCV) * 50), `Low sentence-length variation (CV ${m.burstinessCV.toFixed(2)}, target ${t["min-cv"]})`);
    }
    if (m.shortSentencePct < t["min-short-pct"]) {
      deduct("rhythm", Math.min(12, (t["min-short-pct"] - m.shortSentencePct) * 0.85), `Few short sentences (${m.shortSentencePct}% at ${t["short-sentence-words"]} words or fewer, target ${t["min-short-pct"]}%)`);
    }
    if (m.meanSentenceLen > t["max-mean-length"]) {
      deduct("rhythm", Math.min(10, (m.meanSentenceLen - t["max-mean-length"]) * 1.8), `Long average sentence (${m.meanSentenceLen} words, limit ${t["max-mean-length"]})`);
    }
    if (m.monotoneRuns.length > 0) {
      deduct("rhythm", Math.min(8, m.monotoneRuns.length * 2.5), `${m.monotoneRuns.length} run(s) of ${t["monotone-min-run"]}+ similar-length sentences`);
      for (const r of m.monotoneRuns) {
        findings.push({ line: r.line, check: "rhythm", message: `${r.length} medium-long sentences in a row.`, hint: "Break the run with a short sentence." });
      }
    }
  }

  if (on("bold") && m.proseBoldPer1k > t["max-bold-per-1k"]) {
    deduct("bold", Math.min(10, (m.proseBoldPer1k - t["max-bold-per-1k"]) * 1.4), `Heavy bolding in prose (${m.proseBoldSpans} spans, ${m.proseBoldPer1k}/1k words, limit ${t["max-bold-per-1k"]})`);
  }

  if (on("punctuation")) {
    if (m.colonsPer1k > t["max-colons-per-1k"]) {
      deduct("punctuation", Math.min(6, (m.colonsPer1k - t["max-colons-per-1k"]) * 0.7), `Colon-heavy prose (${m.colonsPer1k}/1k words, limit ${t["max-colons-per-1k"]})`);
    }
    if (m.parensPer1k > t["max-parens-per-1k"]) {
      deduct("punctuation", Math.min(5, (m.parensPer1k - t["max-parens-per-1k"]) * 0.8), `Parenthetical-heavy prose (${m.parensPer1k}/1k words, limit ${t["max-parens-per-1k"]})`);
    }
  }

  if (on("cadence") && m.paragraphs >= t["min-paragraphs-for-cadence"] && m.oneSentParaPct < t["min-one-sentence-para-pct"]) {
    deduct("cadence", 4, `Flat paragraph cadence (${m.oneSentParaPct}% single-sentence paragraphs, target ${t["min-one-sentence-para-pct"]}%)`);
  }

  findings.sort((a, b) => a.line - b.line);
  const { monotoneRuns, lexicalPer1k, ...metrics } = m;
  metrics.monotoneRuns = monotoneRuns.length;
  metrics.rhythmApplied = rhythmApplies;

  const finalScore = clampScore(score);
  return {
    file: opts.file || "<input>",
    kind: "markdown",
    score: finalScore,
    grade: gradeFor(finalScore),
    metrics,
    deductions,
    findings,
    headings: parsed.headings.map((h) => ({ line: h.line, text: h.text })),
  };
}

function clampScore(s) {
  return Math.max(0, Math.min(100, Math.round(s)));
}

// Cross-file heading repetition. Mutates results: adds findings and deducts.
export function applyRepetition(results, checks) {
  if (!checks.has("repetition")) return [];
  const map = new Map();
  for (const r of results) {
    if (r.kind !== "markdown") continue;
    for (const h of r.headings) {
      const norm = h.text.toLowerCase().replace(/\s+/g, " ").trim();
      if (norm.length < 4) continue;
      if (!map.has(norm)) map.set(norm, []);
      map.get(norm).push({ result: r, line: h.line, text: h.text });
    }
  }
  const dups = [];
  for (const occ of map.values()) {
    const files = [...new Set(occ.map((o) => o.result.file))];
    if (files.length < 2) continue;
    dups.push({ heading: occ[0].text, files });
    for (const o of occ) {
      o.result.findings.push({ line: o.line, check: "repetition", message: `Heading repeated in ${files.length} files.`, hint: "Give each document its own subheads." });
      o.result._dupCount = (o.result._dupCount || 0) + 1;
    }
  }
  for (const r of results) {
    if (!r._dupCount) continue;
    const pts = Math.min(8, r._dupCount * 2);
    r.deductions.push({ check: "repetition", pts, reason: `${r._dupCount} heading(s) repeated across files` });
    r.score = clampScore(r.score - pts);
    r.grade = gradeFor(r.score);
    r.findings.sort((a, b) => a.line - b.line);
    delete r._dupCount;
  }
  return dups;
}

// JSON metadata: every string value is checked for typography and filler.
const MAX_JSON_STRINGS = 20000;
export function analyzeJson(raw, opts = {}) {
  const checks = opts.checks || new Set(CHECKS);
  const lexicon = opts.lexicon || buildLexicon();
  const file = opts.file || "<input>";
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { file, kind: "meta", score: 100, grade: "human", metrics: {}, deductions: [], findings: [], error: `Invalid JSON: ${e.message}`, headings: [] };
  }
  const lines = raw.split(/\r?\n/);
  const lineOf = (s) => {
    const needle = JSON.stringify(s).slice(1, -1).slice(0, 60);
    const idx = lines.findIndex((l) => l.includes(needle));
    return idx >= 0 ? idx + 1 : 1;
  };
  const findings = [];
  let typo = 0;
  let lex = 0;
  let seen = 0;
  const walk = (v, p, depth) => {
    if (seen > MAX_JSON_STRINGS || depth > 64) return;
    if (typeof v === "string") {
      seen++;
      const s = v.slice(0, MAX_LINE_CHARS);
      if (checks.has("typography")) {
        TYPOGRAPHY_RE.lastIndex = 0;
        if (TYPOGRAPHY_RE.test(s)) {
          typo++;
          findings.push({ line: lineOf(v), check: "typography", message: `Banned character in ${p}.`, hint: "Use a plain hyphen, comma, or straight quote." });
        }
        TYPOGRAPHY_RE.lastIndex = 0;
      }
      if (checks.has("lexical")) {
        for (const pat of lexicon) {
          pat.regex.lastIndex = 0;
          if (pat.regex.test(s)) {
            lex++;
            findings.push({ line: lineOf(v), check: "lexical", message: `Filler phrase "${pat.label}" in ${p}.`, hint: pat.hint, phrase: pat.label });
          }
          pat.regex.lastIndex = 0;
        }
      }
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${p}[${i}]`, depth + 1));
    } else if (v && typeof v === "object") {
      for (const k of Object.keys(v)) walk(v[k], p ? `${p}.${k}` : k, depth + 1);
    }
  };
  walk(data, "", 0);
  const deductions = [];
  let score = 100;
  if (typo) { const pts = Math.min(20, typo * 5); score -= pts; deductions.push({ check: "typography", pts, reason: `${typo} string(s) with em/en dashes or curly quotes` }); }
  if (lex) { const pts = Math.min(18, lex * 2); score -= pts; deductions.push({ check: "lexical", pts, reason: `${lex} filler phrase hit(s)` }); }
  findings.sort((a, b) => a.line - b.line);
  const s = clampScore(score);
  return { file, kind: "meta", score: s, grade: gradeFor(s), metrics: { strings: seen }, deductions, findings, headings: [] };
}

// Derive thresholds from the consumer's own reference writing. Explicit
// thresholds always win over these; see config.js.
export function calibrate(rawDocs, opts = {}) {
  const t = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds || {}) };
  const ms = rawDocs.map((raw) => measure(parseMarkdown(raw, []), t));
  const rhythmDocs = ms.filter((m) => m.sentences >= t["min-sentences-for-rhythm"]);
  if (ms.length === 0) return { files: 0, thresholds: {} };
  const max = (arr) => Math.max(...arr);
  const min = (arr) => Math.min(...arr);
  const derived = {
    "max-bold-per-1k": round1(max(ms.map((m) => m.proseBoldPer1k)) + 1),
    "max-colons-per-1k": round1(max(ms.map((m) => m.colonsPer1k)) + 2),
    "max-parens-per-1k": round1(max(ms.map((m) => m.parensPer1k)) + 2),
    "listicle-max-per-1k": round1(max(ms.map((m) => m.boldLeadPer1k)) + 0.5),
  };
  if (rhythmDocs.length > 0) {
    derived["min-cv"] = Math.max(0, Math.round((min(rhythmDocs.map((m) => m.burstinessCV)) - 0.05) * 100) / 100);
    derived["min-short-pct"] = Math.max(0, round1(min(rhythmDocs.map((m) => m.shortSentencePct)) - 5));
    derived["max-mean-length"] = round1(max(rhythmDocs.map((m) => m.meanSentenceLen)) + 2);
  }
  return { files: ms.length, thresholds: derived };
}
