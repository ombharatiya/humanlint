// Markdown to prose. Pure functions over text: no file system, no network.
// This file runs in Node and in the browser.
//
// The input is untrusted and can be large, so every routine here is linear
// in the size of its input. Two rules keep it that way:
//
//   1. Per-line regexes only ever see one line, cut to MAX_LINE_CHARS.
//   2. Anything that runs on a whole paragraph (which can be as long as the
//      file) is a single forward scan. Where a construct needs to look ahead
//      for a closing character, the answer comes from a table built in one
//      pass, never from a fresh scan per opener.
//
// Positions are tracked all the way through, so a finding can point at the
// exact characters in the source, even when the phrase wraps across lines.

import { TYPOGRAPHY_RE, ANNOUNCER_RE, STOCK_HEADING_RE, TOP_OK_HEADING_RE, NEGATION_RE, STRUCTURAL, NEGATION } from "./patterns.js";

// Longer lines are cut before analysis.
export const MAX_LINE_CHARS = 5000;

const MAX_LINK_DEST = 2000;
const MAX_LINK_LABEL = 300;
const MAX_TAG = 200;
const FRONT_MATTER_MAX_LINES = 200;

const WORD_RE = /[\p{L}\p{N}]+(?:['\u2019-][\p{L}\p{N}]+)*/gu;

export function countWords(s) {
  const m = s.match(WORD_RE);
  return m ? m.length : 0;
}

// ---------------------------------------------------------------- inline

const SP = 32;
const ESCAPABLE = new Set([..."!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"].map((c) => c.charCodeAt(0)));
const URL_TRAILING = new Set([...".,;:!?)]}'\""].map((c) => c.charCodeAt(0)));

const isWs = (c) => c === 32 || (c >= 9 && c <= 13) || c === 160;
const isWordCode = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c > 191;

// before[i] is how many times `code` occurs in t[0..i).
function countTable(t, code) {
  const n = t.length;
  const before = new Int32Array(n + 2);
  for (let i = 0; i < n; i++) before[i + 1] = before[i] + (t.charCodeAt(i) === code ? 1 : 0);
  before[n + 1] = before[n];
  return before;
}

// next[i] is the smallest j >= i with t[j] === code, or -1.
function nextTable(t, code) {
  const n = t.length;
  const next = new Int32Array(n + 2).fill(-1);
  let last = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (t.charCodeAt(i) === code) last = i;
    next[i] = last;
  }
  return next;
}

// Backtick runs, each with the index of the next run of the same length.
function tickRuns(t) {
  const start = [];
  const len = [];
  for (let i = t.indexOf("`"); i !== -1; ) {
    let j = i;
    while (t.charCodeAt(j) === 96) j++;
    start.push(i);
    len.push(j - i);
    i = t.indexOf("`", j);
  }
  const closer = new Int32Array(start.length).fill(-1);
  const seen = new Map();
  for (let r = start.length - 1; r >= 0; r--) {
    if (seen.has(len[r])) closer[r] = seen.get(len[r]);
    seen.set(len[r], r);
  }
  return { start, len, closer };
}

/**
 * Strip inline Markdown from one block of text.
 *
 * Returns { plain, map, bold }. `plain` is the readable text: code spans
 * become "CODE", URLs become "URL", images and HTML tags vanish, link text
 * and emphasized text stay, and whitespace collapses to single spaces.
 * `map[i]` is the index in the input of the character that produced
 * plain[i]; map[plain.length] is the input length. `bold` counts the bold
 * spans, not counting anything inside code.
 */
export function inlinePlain(t) {
  const n = t.length;
  const out = []; // char codes; -1 marks a "[" that turned out to open a link
  const src = []; // input index for each entry of `out`
  const brackets = []; // open "[" and "![": { at: index in `out`, image }
  const stars = []; // open "*" runs: { at, len }
  const unders = []; // open "_" runs
  let parens = null;
  let opens = null;
  let closers = null;
  let bold = 0; // closed ** or __ pairs, for the bold check
  let gts = null;
  let lts = null;
  let ticks = null;
  let tickAt = 0;

  const push = (code, at) => {
    out.push(code);
    src.push(at);
  };
  const space = (at) => {
    if (out.length && out[out.length - 1] !== SP) push(SP, at);
  };
  const placeholder = (word, at, nextCode) => {
    space(at);
    for (let k = 0; k < word.length; k++) push(word.charCodeAt(k), at);
    if (isWordCode(nextCode)) push(SP, at);
  };
  const codeAt = (i) => (i < n ? t.charCodeAt(i) : SP);
  // Drop everything written since `at`. Used for image alt text.
  const rewind = (at) => {
    out.length = at;
    src.length = at;
    while (stars.length && stars[stars.length - 1].at >= at) stars.pop();
    while (unders.length && unders[unders.length - 1].at >= at) unders.pop();
  };

  let i = 0;
  while (i < n) {
    const c = t.charCodeAt(i);

    if (c === 92 && i + 1 < n && ESCAPABLE.has(t.charCodeAt(i + 1))) {
      push(t.charCodeAt(i + 1), i + 1);
      i += 2;
      continue;
    }

    if (c === 96) {
      if (!ticks) ticks = tickRuns(t);
      while (tickAt < ticks.start.length && ticks.start[tickAt] < i) tickAt++;
      if (tickAt < ticks.start.length && ticks.start[tickAt] === i) {
        const len = ticks.len[tickAt];
        const close = ticks.closer[tickAt];
        if (close !== -1) {
          const end = ticks.start[close] + len;
          placeholder("CODE", i, codeAt(end));
          i = end;
          tickAt = close + 1;
          continue;
        }
        for (let k = 0; k < len; k++) push(96, i + k);
        i += len;
        tickAt++;
        continue;
      }
      push(96, i);
      i++;
      continue;
    }

    if (c === 33 && i + 1 < n && t.charCodeAt(i + 1) === 91) {
      brackets.push({ at: out.length, image: true });
      push(33, i);
      push(91, i + 1);
      i += 2;
      continue;
    }
    if (c === 91) {
      brackets.push({ at: out.length, image: false });
      push(91, i);
      i++;
      continue;
    }
    if (c === 93) {
      const open = brackets.pop();
      if (open) {
        let end = -1;
        const nx = codeAt(i + 1);
        if (nx === 40) {
          parens ??= nextTable(t, 41);
          const j = parens[i + 2];
          if (j !== -1 && j - i <= MAX_LINK_DEST) {
            end = j;
            // A destination may hold balanced parentheses, as in
            // ".../wiki/Foo_(bar)". Each step is a table lookup, and the
            // number of steps is capped, so this stays constant per link.
            opens ??= countTable(t, 40);
            let need = opens[j] - opens[i + 2];
            for (let step = 0; need > 0 && step < 8; step++) {
              const nxt = parens[end + 1];
              if (nxt === -1 || nxt - i > MAX_LINK_DEST) break;
              need += opens[nxt] - opens[end + 1] - 1;
              end = nxt;
            }
            if (need !== 0) end = j;
          }
        } else if (nx === 91) {
          closers ??= nextTable(t, 93);
          const j = closers[i + 2];
          if (j !== -1 && j - i <= MAX_LINK_LABEL) end = j;
        }
        if (end !== -1) {
          if (open.image) rewind(open.at);
          else out[open.at] = -1;
          i = end + 1;
          continue;
        }
        // Footnote reference: [^id]
        if (!open.image && out[open.at + 1] === 94) {
          rewind(open.at);
          i++;
          continue;
        }
      }
      push(93, i);
      i++;
      continue;
    }

    if (c === 60 && i + 1 < n) {
      const d = t.charCodeAt(i + 1);
      const tagLike = (d >= 65 && d <= 90) || (d >= 97 && d <= 122) || d === 47 || d === 33 || d === 63;
      if (tagLike) {
        gts ??= nextTable(t, 62);
        lts ??= nextTable(t, 60);
        const gt = gts[i + 1];
        const lt = lts[i + 1];
        if (gt !== -1 && gt - i <= MAX_TAG && (lt === -1 || lt > gt)) {
          const inner = t.slice(i + 1, gt);
          const autolink = /^[a-z][a-z0-9+.-]{1,31}:\S*$/i.test(inner) || /^[^\s@]+@[^\s@]+$/.test(inner);
          if (autolink) placeholder("URL", i, codeAt(gt + 1));
          else space(i);
          i = gt + 1;
          continue;
        }
      }
      push(60, i);
      i++;
      continue;
    }

    if ((c === 104 || c === 72) && (i === 0 || !isWordCode(t.charCodeAt(i - 1))) && /^https?:\/\//i.test(t.slice(i, i + 8))) {
      let j = i;
      while (j < n && !isWs(t.charCodeAt(j))) j++;
      // Trailing punctuation belongs to the sentence, not to the URL.
      while (j > i + 8 && URL_TRAILING.has(t.charCodeAt(j - 1))) j--;
      placeholder("URL", i, codeAt(j));
      i = j;
      continue;
    }

    if (c === 42 || c === 95) {
      let j = i;
      while (j < n && t.charCodeAt(j) === c) j++;
      const before = i > 0 ? t.charCodeAt(i - 1) : SP;
      const after = codeAt(j);
      // A run closes the nearest open run of the same character, and both
      // disappear. A run with no partner is literal text, like the star in
      // "2 * 3" or ".*". Underscores inside a word (snake_case) never pair.
      const inWord = c === 95 && isWordCode(before) && isWordCode(after);
      const canOpen = !isWs(after) && !inWord;
      const canClose = !isWs(before) && !inWord;
      const stack = c === 42 ? stars : unders;
      if (canClose && stack.length) {
        const open = stack.pop();
        for (let k = 0; k < open.len; k++) out[open.at + k] = -1;
        if (open.len >= 2 && j - i >= 2) bold++;
      } else {
        if (canOpen) stack.push({ at: out.length, len: j - i });
        for (let k = i; k < j; k++) push(c, k);
      }
      i = j;
      continue;
    }

    if (c === 126 && i + 1 < n && t.charCodeAt(i + 1) === 126) {
      i += 2;
      continue;
    }

    if (isWs(c)) {
      space(i);
      i++;
      continue;
    }

    push(c, i);
    i++;
  }

  // Drop removed brackets, collapse spaces that became adjacent, and trim.
  let plain = "";
  const map = [];
  const chunk = [];
  let lastSpace = true;
  for (let k = 0; k < out.length; k++) {
    const code = out[k];
    if (code === -1) continue;
    if (code === SP) {
      if (lastSpace) continue;
      lastSpace = true;
    } else {
      lastSpace = false;
    }
    chunk.push(code);
    map.push(src[k]);
    if (chunk.length === 8192) {
      plain += String.fromCharCode.apply(null, chunk);
      chunk.length = 0;
    }
  }
  plain += String.fromCharCode.apply(null, chunk);
  if (plain.endsWith(" ")) {
    plain = plain.slice(0, -1);
    map.pop();
  }
  map.push(n);
  return { plain, map: Int32Array.from(map), bold };
}

export function stripInlineMarkdown(text) {
  return inlinePlain(String(text)).plain;
}

// ------------------------------------------------------------- sentences

// The lookbehind makes the engine try each run of end punctuation once,
// from its first character. Without it a long row of dots is quadratic.
const BOUNDARY_RE = /(?<![.!?])([.!?]+)(["'\u201D\u2019)\]]*)\s+/g;
const STARTER_RE = /[\p{Lu}\p{N}"'(\[\u201C\u2018]/u;
// Abbreviations that almost never end a sentence. "a.m." and "p.m." are
// left out on purpose: "at 2 a.m. It was late." is two sentences.
const ABBREV_RE = /(?:^|[^\p{L}])(?:e\.g|i\.e|a\.k\.a|u\.s|u\.k|vs|dr|mr|mrs|ms|st|jr|sr|etc|fig|cf|al|prof|approx)$/iu;
const NUMBER_SIGN_RE = /(?:^|[^\p{L}])No$/u; // "No. 5", but not "The answer was no."

/** Sentence boundaries in plain text, as [start, end) index pairs. */
export function sentenceSpans(plain) {
  const spans = [];
  let start = 0;
  BOUNDARY_RE.lastIndex = 0;
  let m;
  while ((m = BOUNDARY_RE.exec(plain)) !== null) {
    const next = BOUNDARY_RE.lastIndex;
    if (next >= plain.length) break;
    if (!STARTER_RE.test(plain[next])) continue;
    const marks = m[1];
    if (marks.length >= 3 && !/[!?]/.test(marks)) continue; // ellipsis
    if (marks === ".") {
      const before = plain.slice(Math.max(0, m.index - 16), m.index);
      if (ABBREV_RE.test(before)) continue;
      if (NUMBER_SIGN_RE.test(before) && /\p{N}/u.test(plain[next])) continue;
    }
    spans.push([start, m.index + marks.length + m[2].length]);
    start = next;
  }
  if (start < plain.length) spans.push([start, plain.length]);
  return spans;
}

export function splitSentences(text) {
  const plain = String(text).replace(/\s+/g, " ").trim();
  return sentenceSpans(plain)
    .map(([s, e]) => plain.slice(s, e))
    .filter((s) => countWords(s) >= 1);
}

// ---------------------------------------------------------------- blocks

const FENCE_OPEN_RE = /^(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^(`{3,}|~{3,})[ \t]*$/;
const RULE_RE = /^([-*_])(?:[ \t]*\1){2,}$/;
const SETEXT_RE = /^(?:=+|-{2,})$/;
const ATX_RE = /^(#{1,6})(?:[ \t]+(.*))?$/;
const LIST_RE = /^([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const TASK_RE = /^\[[ xX]\][ \t]+/;
const BOLD_LEAD_RE = /^\*\*[^*]{2,110}\*\*(?:\s|$|[:.-])/;
const TABLE_RULE_RE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/;
const RAW_HTML_RE = /^<(pre|script|style|svg|math|textarea|table)\b/i;
const ALERT_RE = /^\[!(?:note|tip|important|warning|caution)\]$/i;
const LINK_DEF_RE = /^\[(?!\^)[^\]]{1,300}\]:[ \t]+\S/; // [label]: https://example.com
const CAPTION_RE = /^[*_](?:figure|fig\.|table|image|photo|source|credit|caption|listing|chart|diagram)\b.*[*_]$/i;
const HAS_WORD_RE = /[\p{L}\p{N}]/u;

// Front matter opens the file with --- (YAML) or +++ (TOML). A document can
// also open with a thematic break, so the line after the opener has to look
// like data: a key, a list item, a comment, or the closing line.
const YAML_START_RE = /^(?:#|-\s|---$|\.\.\.$|[\w"'.-][^:]{0,200}:(?:\s|$))/;
const TOML_START_RE = /^(?:#|\[|\+\+\+$|[\w"'.-]{1,200}\s*=)/;

function frontMatterEnd(lineAt, lineCount) {
  const first = lineAt(0).trim();
  if (first !== "---" && first !== "+++") return 0;
  if (lineCount < 2 || !(first === "---" ? YAML_START_RE : TOML_START_RE).test(lineAt(1).trim())) return 0;
  const limit = Math.min(lineCount, FRONT_MATTER_MAX_LINES);
  for (let k = 1; k < limit; k++) {
    const s = lineAt(k).trim();
    if (s === first || (first === "---" && s === "...")) return k + 1;
  }
  return 0;
}

// "## Title ##" is the heading "Title". The closing run must follow a
// space: "C#" keeps its sign. A scan from the end, since a regex for this
// is quadratic on a long row of spaces.
function stripClosingHashes(body) {
  let e = body.length;
  while (e > 0 && body.charCodeAt(e - 1) === 35) e--;
  if (e === body.length) return body;
  if (e === 0) return "";
  const before = body.charCodeAt(e - 1);
  return before === 32 || before === 9 ? body.slice(0, e).trimEnd() : body;
}

/**
 * Parse a Markdown document into the prose it contains.
 *
 * Returns:
 *   blocks      paragraphs and list items in document order, each with
 *               { kind, line, quote, text, plain, at, sentences }
 *   paragraphs  the blocks of kind "paragraph"
 *   items       the blocks of kind "item"
 *   headings    [{ line, level, text, start, end }]
 *   boldLeadBullets, typographyHits, structuralHits, lexicalHits
 *   locate      (offset) -> { line, column }, both 1-based
 *
 * `at` maps an index in `plain` to an offset in the original text.
 * `lexicon` comes from buildLexicon(); pass [] to skip phrase matching.
 */
export function parseMarkdown(raw, lexicon = []) {
  const text = typeof raw === "string" ? raw : String(raw ?? "");

  // A line ends at \n, at \r\n, or at a lone \r.
  const lineStart = [text.charCodeAt(0) === 0xfeff ? 1 : 0];
  if (text.includes("\r")) {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) lineStart.push(i + 1);
    }
  } else {
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lineStart.push(i + 1);
  }
  const lineCount = lineStart.length;
  const lineAt = (k) => {
    const s = lineStart[k];
    let e = k + 1 < lineCount ? lineStart[k + 1] - 1 : text.length;
    if (e > s && text.charCodeAt(e - 1) === 13) e--;
    return text.slice(s, Math.min(e, s + MAX_LINE_CHARS));
  };
  const locate = (offset) => {
    let lo = 0;
    let hi = lineCount - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStart[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - lineStart[lo] + 1 };
  };

  const blocks = [];
  const headings = [];
  const boldLeadBullets = [];
  const structuralHits = [];
  const lexicalHits = [];
  const typoByLine = new Map();

  const scanProse = (plain, at) => {
    TYPOGRAPHY_RE.lastIndex = 0;
    let m;
    while ((m = TYPOGRAPHY_RE.exec(plain)) !== null) {
      const start = at[m.index];
      const { line, column } = locate(start);
      let hit = typoByLine.get(line);
      if (!hit) typoByLine.set(line, (hit = { line, column, start, end: start + 1, chars: [], ranges: [] }));
      if (!hit.chars.includes(m[0])) hit.chars.push(m[0]);
      hit.ranges.push([start, start + 1]);
    }
    for (const pat of lexicon) {
      pat.regex.lastIndex = 0;
      while ((m = pat.regex.exec(plain)) !== null) {
        if (m[0].length === 0) {
          pat.regex.lastIndex++;
          continue;
        }
        const start = at[m.index];
        const last = at[m.index + m[0].length - 1];
        // Every character of a CODE or URL placeholder maps to one source
        // position. A match that sits inside one is not in the prose.
        if (m[0].length > 1 && last === start) continue;
        lexicalHits.push({ line: locate(start).line, label: pat.label, hint: pat.hint, match: m[0], start, end: last + 1 });
      }
      pat.regex.lastIndex = 0;
    }
  };

  // Turn collected line pieces into a block: join, strip inline Markdown,
  // and compose the two position maps.
  const compose = (segs) => {
    let joined = "";
    const srcParts = [];
    let prevEnd = 0;
    for (let s = 0; s < segs.length; s++) {
      const [off, str] = segs[s];
      if (s > 0) {
        joined += " ";
        srcParts.push(prevEnd);
      }
      joined += str;
      for (let j = 0; j < str.length; j++) srcParts.push(off + j);
      prevEnd = off + str.length;
    }
    srcParts.push(prevEnd);
    const { plain, map, bold } = inlinePlain(joined);
    const at = new Int32Array(map.length);
    for (let j = 0; j < map.length; j++) at[j] = srcParts[map[j]];
    return { text: joined, plain, at, bold };
  };

  let cur = null; // open paragraph or list item: { kind, quote, line, segs, pipe }
  const flush = () => {
    const b = cur;
    cur = null;
    if (!b || b.segs.length === 0) return;
    // An italic one-line caption ("*Figure 2: request flow*") is not prose.
    if (b.kind === "paragraph" && b.segs.length === 1 && CAPTION_RE.test(b.segs[0][1])) return;
    const { text: joined, plain, at, bold } = compose(b.segs);
    if (!HAS_WORD_RE.test(plain)) return; // images, badges, bare tags
    const sentences = [];
    for (const [s, e] of sentenceSpans(plain)) {
      const str = plain.slice(s, e);
      const words = countWords(str);
      if (words < 1) continue;
      const start = at[s];
      sentences.push({ text: str, words, start, end: at[e - 1] + 1, line: locate(start).line });
    }
    const block = { kind: b.kind, quote: b.quote, line: b.line, startLine: b.line, text: joined, plain, at, bold, sentences };
    blocks.push(block);
    scanProse(plain, at);

    for (const s of sentences) {
      if (ANNOUNCER_RE.test(s.text)) {
        structuralHits.push({ id: "enumerated_announcer", line: s.line, start: s.start, end: s.end, ...pick(STRUCTURAL.enumerated_announcer) });
      }
    }
    NEGATION_RE.lastIndex = 0;
    let m;
    while ((m = NEGATION_RE.exec(plain)) !== null) {
      const start = at[m.index];
      const end = at[m.index + m[0].length - 1] + 1;
      structuralHits.push({ id: "negation_contrast", line: locate(start).line, start, end, message: NEGATION.message, hint: NEGATION.hint });
    }
    NEGATION_RE.lastIndex = 0;
  };

  const addHeading = (level, segs, line) => {
    const { plain, at } = compose(segs);
    if (!HAS_WORD_RE.test(plain)) return;
    const start = at[0];
    const end = at[plain.length - 1] + 1;
    headings.push({ line, level, text: plain, start, end });
    scanProse(plain, at);
  };

  let fence = null; // { ch, len }
  let rawHtml = null; // closing-tag regex
  let inComment = false;
  let inTable = false;
  let inList = false;
  let inCode = false; // indented code block

  for (let k = frontMatterEnd(lineAt, lineCount); k < lineCount; k++) {
    const line = lineAt(k);
    const lineNo = k + 1;

    // Indentation, then any blockquote markers.
    let p = 0;
    let cols = 0;
    while (p < line.length && (line[p] === " " || line[p] === "\t")) {
      cols += line[p] === "\t" ? 4 : 1;
      p++;
    }
    let quote = false;
    while (p < line.length && line[p] === ">") {
      quote = true;
      p++;
      while (p < line.length && (line[p] === " " || line[p] === "\t")) p++;
    }
    const content = line.slice(p).trimEnd();
    const off = lineStart[k] + p;

    if (fence) {
      const m = FENCE_CLOSE_RE.exec(content);
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len) fence = null;
      continue;
    }
    if (inComment) {
      if (content.includes("-->")) inComment = false;
      continue;
    }
    if (rawHtml) {
      if (rawHtml.test(content)) rawHtml = null;
      continue;
    }

    if (content === "") {
      flush();
      inTable = false;
      continue;
    }

    // Indented code: four columns in, after a blank line, outside a list.
    if (!quote && cols >= 4 && !cur && !inList) {
      inCode = true;
      continue;
    }
    if (inCode) {
      if (!quote && cols >= 4) continue;
      inCode = false;
    }

    let m = FENCE_OPEN_RE.exec(content);
    if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      flush();
      fence = { ch: m[1][0], len: m[1].length };
      continue;
    }

    if (content.startsWith("<!--")) {
      flush();
      if (!content.includes("-->", 4)) inComment = true;
      continue;
    }
    m = RAW_HTML_RE.exec(content);
    if (m) {
      flush();
      const close = new RegExp(`</${m[1]}\\s*>`, "i");
      if (!close.test(content)) rawHtml = close;
      continue;
    }

    if (SETEXT_RE.test(content) && cur && cur.kind === "paragraph" && !cur.quote && !quote) {
      const b = cur;
      cur = null;
      addHeading(content[0] === "=" ? 1 : 2, b.segs, b.line);
      continue;
    }
    if (RULE_RE.test(content)) {
      flush();
      if (cols < 2) inList = false;
      continue;
    }

    m = ATX_RE.exec(content);
    if (m) {
      flush();
      inTable = false;
      if (cols < 2) inList = false;
      const body = stripClosingHashes(m[2] || "").trim();
      if (body) addHeading(m[1].length, [[off + content.indexOf(body, m[1].length), body]], lineNo);
      continue;
    }

    // Tables are data, not prose.
    if (content.includes("|") && TABLE_RULE_RE.test(content)) {
      if (cur && cur.pipe) cur.segs.pop(); // the header row
      flush();
      inTable = true;
      continue;
    }
    if (inTable) {
      if (content.includes("|")) continue;
      inTable = false;
    }
    if (content.length > 1 && content[0] === "|" && content[content.length - 1] === "|") {
      flush();
      continue;
    }

    if (ALERT_RE.test(content) || (!cur && LINK_DEF_RE.test(content))) {
      flush();
      continue;
    }

    m = LIST_RE.exec(content);
    // A number other than 1 cannot interrupt a paragraph ("... in\n1995. Then").
    if (m && !(cur && cur.kind === "paragraph" && m[1].length > 1 && !/^1[.)]$/.test(m[1]))) {
      flush();
      inList = true;
      let body = m[2];
      let bodyOff = off + content.length - body.length;
      const task = TASK_RE.exec(body);
      if (task) {
        body = body.slice(task[0].length);
        bodyOff += task[0].length;
      }
      if (body) {
        const lead = BOLD_LEAD_RE.exec(body);
        if (lead) {
          const end = bodyOff + lead[0].replace(/[\s:.-]+$/, "").length;
          boldLeadBullets.push({ line: lineNo, start: bodyOff, end, snippet: body.slice(0, 100) });
        }
        cur = { kind: "item", quote, line: lineNo, segs: [[bodyOff, body]], pipe: false };
      }
      continue;
    }
    if (/^[-*+]$/.test(content)) {
      flush();
      inList = true;
      continue;
    }

    // Plain text: continue the open block or start a paragraph.
    if (cur && (cur.quote === quote || cur.quote)) {
      cur.segs.push([off, content]);
      cur.pipe = content.includes("|");
    } else {
      flush();
      if (!quote && cols < 2) inList = false;
      cur = { kind: "paragraph", quote, line: lineNo, segs: [[off, content]], pipe: content.includes("|") };
    }
  }
  flush();

  // "Summary" is a normal name for an abstract at the top of a document.
  // It only reads as a stock wrap-up when it is one of the last two headings.
  headings.forEach((h, idx) => {
    if (h.level < 2 || !STOCK_HEADING_RE.test(h.text)) return;
    if (TOP_OK_HEADING_RE.test(h.text) && idx < headings.length - 2) return;
    structuralHits.push({ id: "corporate_subheading", line: h.line, start: h.start, end: h.end, ...pick(STRUCTURAL.corporate_subheading) });
  });

  const typographyHits = [...typoByLine.values()].sort((a, b) => a.line - b.line);
  for (const hit of typographyHits) hit.end = hit.ranges[hit.ranges.length - 1][1];
  structuralHits.sort((a, b) => a.start - b.start);
  // Longest first at each position, then drop a hit that sits inside
  // another one: "plays a pivotal role" is one finding, not also "pivotal".
  lexicalHits.sort((a, b) => a.start - b.start || b.end - a.end);
  let covered = -1;
  const distinct = lexicalHits.filter((h) => {
    if (h.end <= covered) return false;
    covered = h.end;
    return true;
  });

  return {
    blocks,
    paragraphs: blocks.filter((b) => b.kind === "paragraph"),
    items: blocks.filter((b) => b.kind === "item"),
    headings,
    boldLeadBullets,
    typographyHits,
    structuralHits,
    lexicalHits: distinct,
    locate,
  };
}

function pick({ message, hint }) {
  return { message, hint };
}
