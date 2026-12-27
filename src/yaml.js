// A deliberately small YAML subset parser for the `config` input, so the
// action stays free of runtime dependencies. It supports block mappings,
// block sequences ("- item"), flow sequences ([a, b]), block scalars (| and >),
// quoted and plain scalars, numbers, booleans, null, and # comments.
// Anchors, aliases, tags, and multi-document streams are rejected.

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_LINES = 2000;

export function parseYaml(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > MAX_LINES) throw new Error("config is too long.");
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (/\t/.test(raw.match(/^\s*/)[0])) throw new Error(`config line ${i + 1}: tabs are not allowed for indentation.`);
    const content = stripComment(raw);
    if (content.trim() === "" ) continue;
    if (content.trim() === "---" && items.length === 0) continue;
    items.push({ indent: raw.length - raw.trimStart().length, text: content.trim(), lineNo: i + 1, raw });
  }
  const state = { items, pos: 0, lines };
  if (items.length === 0) return {};
  const value = parseBlock(state, items[0].indent);
  if (state.pos < items.length) {
    throw new Error(`config line ${items[state.pos].lineNo}: unexpected indentation.`);
  }
  return value;
}

function stripComment(line) {
  let inS = false;
  let inD = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === "#" && !inS && !inD && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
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
    if (it.indent > indent) throw new Error(`config line ${it.lineNo}: unexpected indentation.`);
    if (!(it.text.startsWith("- ") || it.text === "-")) break;
    const rest = it.text === "-" ? "" : it.text.slice(2).trim();
    state.pos++;
    if (rest === "") {
      const next = state.items[state.pos];
      out.push(next && next.indent > indent ? parseBlock(state, next.indent) : null);
    } else if (/^[^"'[{][^:]*:(\s|$)/.test(rest)) {
      throw new Error(`config line ${it.lineNo}: mappings inside sequences are not supported.`);
    } else {
      out.push(parseScalar(rest, it.lineNo));
    }
    if (out.length > 1000) throw new Error("config list is too long.");
  }
  return out;
}

function parseMap(state, indent) {
  const out = {};
  while (state.pos < state.items.length) {
    const it = state.items[state.pos];
    if (it.indent < indent) break;
    if (it.indent > indent) throw new Error(`config line ${it.lineNo}: unexpected indentation.`);
    const m = it.text.match(/^("[^"]*"|'[^']*'|[^:]+?)\s*:(?:\s+(.*))?$/);
    if (!m) throw new Error(`config line ${it.lineNo}: expected "key: value".`);
    let key = m[1];
    if (/^["']/.test(key)) key = key.slice(1, -1);
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`config line ${it.lineNo}: key "${key}" is not allowed.`);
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
      out[key] = parseScalar(rest, it.lineNo);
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

function parseScalar(s, lineNo) {
  if (/^[&*!]/.test(s)) throw new Error(`config line ${lineNo}: anchors, aliases, and tags are not supported.`);
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) throw new Error(`config line ${lineNo}: unterminated string.`);
    try {
      return JSON.parse(s);
    } catch {
      throw new Error(`config line ${lineNo}: invalid quoted string.`);
    }
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) throw new Error(`config line ${lineNo}: unterminated string.`);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) throw new Error(`config line ${lineNo}: unterminated list.`);
    const inner = s.slice(1, -1).trim();
    if (inner === "") return [];
    return splitFlow(inner).map((x) => parseScalar(x.trim(), lineNo));
  }
  if (s.startsWith("{")) throw new Error(`config line ${lineNo}: inline mappings are not supported. Use block style.`);
  if (/^(true|yes|on)$/i.test(s)) return true;
  if (/^(false|no|off)$/i.test(s)) return false;
  if (/^(null|~)$/i.test(s)) return null;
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
