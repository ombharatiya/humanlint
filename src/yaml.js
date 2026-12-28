// A deliberately small YAML subset parser for the `config` input, so the
// action stays free of runtime dependencies. It supports block mappings,
// block sequences ("- item"), flow sequences ([a, b]), block scalars (| and >),
// quoted and plain scalars, numbers, booleans, null, and # comments.
// Anchors, aliases, tags, and multi-document streams are rejected.
//
// Scalars follow YAML 1.2: only true and false are booleans. "off", "no",
// "on", and "yes" stay strings, so `comment: off` and a phrase list that
// contains "no" mean what they say.

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_LINES = 2000;
const MAX_LINE_CHARS = 2000;

export function parseYaml(text, what = "config") {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > MAX_LINES) throw new Error(`${what} is too long.`);
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (raw.length > MAX_LINE_CHARS) throw new Error(`${what} line ${i + 1} is too long.`);
    if (/\t/.test(raw.match(/^\s*/)[0])) throw new Error(`${what} line ${i + 1}: tabs are not allowed for indentation.`);
    const content = stripComment(raw);
    if (content.trim() === "" ) continue;
    if (content.trim() === "---" && items.length === 0) continue;
    items.push({ indent: raw.length - raw.trimStart().length, text: content.trim(), lineNo: i + 1, raw });
  }
  const state = { items, pos: 0, lines, what };
  if (items.length === 0) return {};
  const value = parseBlock(state, items[0].indent);
  if (state.pos < items.length) {
    throw new Error(`${what} line ${items[state.pos].lineNo}: unexpected indentation.`);
  }
  return value;
}

// Cut a trailing "# comment". A quote only opens a string where a value can
// start, so the apostrophe in "don't" does not hide a comment after it.
function stripComment(line) {
  let quote = "";
  let prev = ""; // last character that was not a space
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if ((c === "'" || c === '"') && (prev === "" || ":-[,".includes(prev)) && (i === 0 || prev === "" || /[\s[,]/.test(line[i - 1]))) {
      quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
    if (c !== " " && c !== "\t") prev = c;
  }
  return line;
}

function parseBlock(state, indent) {
  const first = state.items[state.pos];
  if (first.text.startsWith("- ") || first.text === "-") return parseSeq(state, indent);
  return parseMap(state, indent);
}

function parseSeq(state, indent) {
  const out = [];
  while (state.pos < state.items.length) {
    const it = state.items[state.pos];
    if (it.indent < indent) break;
    if (it.indent > indent) throw new Error(`${state.what} line ${it.lineNo}: unexpected indentation.`);
    if (!(it.text.startsWith("- ") || it.text === "-")) break;
    const rest = it.text === "-" ? "" : it.text.slice(2).trim();
    state.pos++;
    if (rest === "") {
      const next = state.items[state.pos];
      out.push(next && next.indent > indent ? parseBlock(state, next.indent) : null);
    } else if (/^[^"'[{][^:]*:(\s|$)/.test(rest)) {
      throw new Error(`${state.what} line ${it.lineNo}: mappings inside sequences are not supported.`);
    } else {
      out.push(parseScalar(rest, it.lineNo, state.what));
    }
    if (out.length > 1000) throw new Error(`${state.what} list is too long.`);
  }
  return out;
}

function parseMap(state, indent) {
  const out = {};
  while (state.pos < state.items.length) {
    const it = state.items[state.pos];
    if (it.indent < indent) break;
    if (it.indent > indent) throw new Error(`${state.what} line ${it.lineNo}: unexpected indentation.`);
    const m = it.text.match(/^("[^"]*"|'[^']*'|[^:]+?)\s*:(?:\s+(.*))?$/);
    if (!m) throw new Error(`${state.what} line ${it.lineNo}: expected "key: value".`);
    let key = m[1];
    if (/^["']/.test(key)) key = key.slice(1, -1);
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`${state.what} line ${it.lineNo}: key "${key}" is not allowed.`);
    const rest = (m[2] ?? "").trim();
    state.pos++;
    if (rest === "") {
      const next = state.items[state.pos];
      if (next && (next.indent > indent || (next.indent === indent && next.text.startsWith("- ")))) {
        out[key] = parseBlock(state, next.indent);
      } else {
        out[key] = null;
      }
    } else if (rest === "|" || rest === ">" || /^[|>][-+]?$/.test(rest)) {
      out[key] = parseBlockScalar(state, indent, rest[0] === ">", it.lineNo);
    } else {
      out[key] = parseScalar(rest, it.lineNo, state.what);
    }
  }
  return out;
}

function parseBlockScalar(state, parentIndent, folded, lineNo) {
  // Re-read raw lines so blank lines and inner indentation are kept.
  const startLine = lineNo; // 1-based line of the "key: |" line
  const all = state.lines;
  const body = [];
  let blockIndent = -1;
  let i = startLine;
  for (; i < all.length; i++) {
    const raw = all[i];
    if (raw.trim() === "") { body.push(""); continue; }
    const ind = raw.length - raw.trimStart().length;
    if (ind <= parentIndent) break;
    if (blockIndent === -1) blockIndent = ind;
    if (ind < blockIndent) break;
    body.push(raw.slice(blockIndent));
  }
  while (state.pos < state.items.length && state.items[state.pos].lineNo <= i) state.pos++;
  while (body.length && body[body.length - 1] === "") body.pop();
  return folded ? body.join(" ").replace(/\s+/g, " ").trim() : body.join("\n");
}

function parseScalar(s, lineNo, what) {
  if (/^[&*!]/.test(s)) {
    throw new Error(`${what} line ${lineNo}: a value that starts with "${s[0]}" must be in quotes, for example "${s.replace(/"/g, "").slice(0, 40)}". Anchors, aliases, and tags are not supported.`);
  }
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) throw new Error(`${what} line ${lineNo}: unterminated string.`);
    try {
      return JSON.parse(s);
    } catch {
      throw new Error(`${what} line ${lineNo}: invalid quoted string.`);
    }
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) throw new Error(`${what} line ${lineNo}: unterminated string.`);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) throw new Error(`${what} line ${lineNo}: unterminated list.`);
    const inner = s.slice(1, -1).trim();
    if (inner === "") return [];
    return splitFlow(inner).map((x) => parseScalar(x.trim(), lineNo, what));
  }
  if (s.startsWith("{")) throw new Error(`${what} line ${lineNo}: inline mappings are not supported. Use block style.`);
  if (/^(?:true|True|TRUE)$/.test(s)) return true;
  if (/^(?:false|False|FALSE)$/.test(s)) return false;
  if (/^(?:null|Null|NULL|~)$/.test(s)) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function splitFlow(s) {
  const out = [];
  let cur = "";
  let q = "";
  for (const c of s) {
    if (q) {
      cur += c;
      if (c === q) q = "";
    } else if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.filter((x) => x.trim() !== "");
}
